import { describe, expect, it } from "vitest";
import { ComfyClient, encodeMultipart, PromptValidationError } from "../client";
import { ComfyConnection, ExecutionError, GenerationCancelledError, parsePreviewFrame } from "../connection";
import type { HttpRequest, HttpResponse, SocketHandlers, Transport } from "../transport";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A transport where the test decides the HTTP answers and pushes socket messages */
class FakeTransport implements Transport {
  requests: HttpRequest[] = [];
  handlers: SocketHandlers | null = null;
  onRequest: (request: HttpRequest) => HttpResponse = () => json({});

  async request(request: HttpRequest) {
    this.requests.push(request);
    return this.onRequest(request);
  }

  async openSocket(_url: string, handlers: SocketHandlers) {
    this.handlers = handlers;
    return { close: () => undefined };
  }

  push(type: string, data: Record<string, unknown>) {
    this.handlers!.onText(JSON.stringify({ type, data }));
  }
}

function json(body: unknown, status = 200): HttpResponse {
  return { status, contentType: "application/json", body: encoder.encode(JSON.stringify(body)) };
}

const requestedPromptId = (request: HttpRequest) =>
  (JSON.parse(decoder.decode(request.body)) as { prompt_id: string }).prompt_id;

function setup() {
  const transport = new FakeTransport();
  const client = new ComfyClient("http://127.0.0.1:8188/", transport, "client-1");
  return { transport, client, connection: new ComfyConnection(client) };
}

describe("ComfyClient", () => {
  it("builds the socket URL from the base URL", () => {
    expect(setup().client.socketUrl).toBe("ws://127.0.0.1:8188/ws?clientId=client-1");
  });

  it("reads combo options in the old and new object_info formats", async () => {
    const { transport, client } = setup();
    transport.onRequest = (r) =>
      r.url.endsWith("/CheckpointLoaderSimple")
        ? json({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [["a.safetensors", "b.safetensors"], {}] } } } })
        : json({ UpscaleModelLoader: { input: { required: { model_name: ["COMBO", { options: ["4x.pth"] }] } } } });
    expect(await client.comboOptions("CheckpointLoaderSimple", "ckpt_name")).toEqual(["a.safetensors", "b.safetensors"]);
    expect(await client.comboOptions("UpscaleModelLoader", "model_name")).toEqual(["4x.pth"]);
  });

  it("reports node errors when /prompt rejects the graph", async () => {
    const { transport, client } = setup();
    transport.onRequest = () =>
      json(
        {
          error: { message: "Prompt outputs failed validation" },
          node_errors: {
            "5": {
              class_type: "KSampler",
              errors: [{ type: "value_not_in_list", message: "Value not in list", details: "sampler_name: 'x'" }],
            },
          },
        },
        400,
      );
    const error = await client.queuePrompt({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PromptValidationError);
    expect((error as Error).message).toBe(
      "Prompt outputs failed validation\nKSampler (#5): Value not in list - sampler_name: 'x'",
    );
  });

  it("encodes multipart uploads and returns the LoadImage name", async () => {
    const { transport, client } = setup();
    transport.onRequest = () => json({ name: "in.png", subfolder: "latent-studio", type: "input" });
    const name = await client.uploadImage(new Uint8Array([1, 2, 3]), "in.png", "latent-studio");
    expect(name).toBe("latent-studio/in.png");
    const request = transport.requests[0];
    expect(request.contentType).toMatch(/^multipart\/form-data; boundary=/);
    const text = decoder.decode(request.body);
    expect(text).toContain('name="image"; filename="in.png"');
    expect(text).toContain('name="subfolder"\r\n\r\nlatent-studio');
  });

  it("encodeMultipart keeps binary data intact", () => {
    const data = new Uint8Array([0, 255, 13, 10]);
    const { body } = encodeMultipart({ file: { filename: "a.bin", contentType: "application/octet-stream", data } });
    const index = body.findIndex((_, i) => body[i] === 0 && body[i + 1] === 255 && body[i + 2] === 13);
    expect(Array.from(body.slice(index, index + 4))).toEqual([0, 255, 13, 10]);
  });
});

describe("ComfyConnection.execute", () => {
  it("collects output images and reports progress, also for messages that arrive before /prompt answers", async () => {
    const { transport, connection } = setup();
    transport.onRequest = (r) => {
      const id = requestedPromptId(r);
      transport.push("execution_start", { prompt_id: id });
      transport.push("progress", { prompt_id: id, node: "3", value: 1, max: 20 });
      queueMicrotask(() => {
        transport.push("executed", { prompt_id: id, node: "9", output: { images: [{ filename: "a.png", subfolder: "", type: "output" }] } });
        transport.push("executed", { prompt_id: "someone-else", node: "9", output: { images: [{ filename: "x.png" }] } });
        transport.push("execution_success", { prompt_id: id });
      });
      return json({ prompt_id: id, number: 1, node_errors: {} });
    };
    const progress: number[] = [];
    const images = await connection.execute({}, { outputNodeId: "9", onProgress: (p) => progress.push(p.value) });
    expect(images).toEqual([{ filename: "a.png", subfolder: "", type: "output" }]);
    expect(progress).toEqual([1]);
  });

  it("falls back to history when the output node was cached", async () => {
    const { transport, connection } = setup();
    transport.onRequest = (r) => {
      if (r.url.includes("/history/")) {
        return json({ p1: { outputs: { "9": { images: [{ filename: "cached.png", subfolder: "", type: "output" }] } } } });
      }
      queueMicrotask(() => transport.push("execution_success", { prompt_id: "p1" }));
      return json({ prompt_id: "p1", number: 1, node_errors: {} });
    };
    const images = await connection.execute({}, { outputNodeId: "9" });
    expect(images.map((i) => i.filename)).toEqual(["cached.png"]);
  });

  it("rejects with the node error", async () => {
    const { transport, connection } = setup();
    transport.onRequest = (r) => {
      const id = requestedPromptId(r);
      queueMicrotask(() =>
        transport.push("execution_error", {
          prompt_id: id,
          node_id: "1",
          node_type: "CheckpointLoaderSimple",
          exception_message: "Error while deserializing header\n",
        }),
      );
      return json({ prompt_id: id, number: 1, node_errors: {} });
    };
    const error = await connection.execute({}, { outputNodeId: "9" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExecutionError);
    expect((error as Error).message).toBe("CheckpointLoaderSimple: Error while deserializing header");
  });

  it("interrupts and removes the prompt from the queue when cancelled", async () => {
    const { transport, connection } = setup();
    let id = "";
    transport.onRequest = (r) => {
      if (r.url.endsWith("/prompt")) id = requestedPromptId(r);
      return json({ prompt_id: id, number: 1, node_errors: {} });
    };
    const controller = new AbortController();
    const running = connection.execute({}, { outputNodeId: "9", signal: controller.signal });
    await new Promise((r) => setTimeout(r, 0));
    controller.abort();
    await expect(running).rejects.toBeInstanceOf(GenerationCancelledError);
    const paths = transport.requests.map((r) => new URL(r.url).pathname);
    expect(paths).toEqual(["/prompt", "/interrupt", "/queue"]);
    expect(JSON.parse(decoder.decode(transport.requests[2].body))).toEqual({ delete: [id] });
  });

  it("rejects when the socket closes", async () => {
    const { transport, connection } = setup();
    transport.onRequest = (r) => {
      queueMicrotask(() => transport.handlers!.onClose("server went away"));
      return json({ prompt_id: requestedPromptId(r), number: 1, node_errors: {} });
    };
    await expect(connection.execute({}, { outputNodeId: "9" })).rejects.toThrow("server went away");
  });
});

describe("parsePreviewFrame", () => {
  it("reads JPEG and PNG previews and previews with metadata", () => {
    const frame = (event: number, header: number, payload: number[]) => {
      const bytes = new Uint8Array(8 + payload.length);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, event);
      view.setUint32(4, header);
      bytes.set(payload, 8);
      return bytes;
    };
    expect(parsePreviewFrame(frame(1, 1, [9, 9]))).toEqual({ data: new Uint8Array([9, 9]), mimeType: "image/jpeg" });
    expect(parsePreviewFrame(frame(1, 2, [9]))?.mimeType).toBe("image/png");

    const metadata = encoder.encode(JSON.stringify({ image_type: "image/png" }));
    const withMetadata = frame(4, metadata.length, [...metadata, 7, 7]);
    expect(parsePreviewFrame(withMetadata)).toEqual({ data: new Uint8Array([7, 7]), mimeType: "image/png" });
    expect(parsePreviewFrame(frame(3, 0, [1]))).toBeNull();
  });
});
