import type { Transport } from "./transport";

/** A graph in ComfyUI's API format: node id → node */
export type ComfyPrompt = Record<string, ComfyNode>;

export interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title: string };
}

export interface ImageRef {
  filename: string;
  subfolder: string;
  type: "output" | "input" | "temp";
}

/** One entry of /object_info: only the parts used here */
export interface NodeInfo {
  input: {
    required?: Record<string, unknown[]>;
    optional?: Record<string, unknown[]>;
  };
}

export interface NodeError {
  class_type: string;
  errors: { type: string; message: string; details: string }[];
}

/** /prompt refused the graph (validation failed) */
export class PromptValidationError extends Error {
  constructor(
    message: string,
    readonly nodeErrors: Record<string, NodeError>,
  ) {
    super(message);
    this.name = "PromptValidationError";
  }
}

export class ComfyHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    body: string,
  ) {
    super(`ComfyUI returned ${status} for ${path}${body ? `: ${body.slice(0, 300)}` : ""}`);
    this.name = "ComfyHttpError";
  }
}

function comboOf(info: NodeInfo | undefined, inputName: string): string[] {
  const spec = info?.input.required?.[inputName] ?? info?.input.optional?.[inputName];
  if (!spec) return [];
  // Old format: [["a", "b"], {...}]. New format: ["COMBO", { options: ["a", "b"] }]
  if (Array.isArray(spec[0])) return spec[0] as string[];
  const options = (spec[1] as { options?: unknown } | undefined)?.options;
  return Array.isArray(options) ? (options as string[]) : [];
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/** Builds a multipart/form-data body. Values that are Uint8Array are sent as files. */
export function encodeMultipart(
  fields: Record<string, string | { filename: string; contentType: string; data: Uint8Array }>,
): { contentType: string; body: Uint8Array } {
  const boundary = `----LatentStudio${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const parts: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields)) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${name}"`;
    if (typeof value === "string") {
      parts.push(textEncoder.encode(`${header}\r\n\r\n${value}\r\n`));
    } else {
      header += `; filename="${value.filename}"\r\nContent-Type: ${value.contentType}\r\n\r\n`;
      parts.push(textEncoder.encode(header), value.data, textEncoder.encode("\r\n"));
    }
  }
  parts.push(textEncoder.encode(`--${boundary}--\r\n`));

  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.length;
  }
  return { contentType: `multipart/form-data; boundary=${boundary}`, body };
}

/** Formats /prompt's node_errors into lines like "KSampler: Value not in list: ..." */
export function describeNodeErrors(nodeErrors: Record<string, NodeError>): string[] {
  return Object.entries(nodeErrors).flatMap(([id, e]) =>
    e.errors.map((err) => `${e.class_type} (#${id}): ${err.message}${err.details ? ` - ${err.details}` : ""}`),
  );
}

export interface QueueEntry {
  number: number;
  promptId: string;
  nodeCount: number;
  /** The client that queued it; this app's own client id for its prompts */
  clientId: string | null;
  /** extra_data.extra_pnginfo: holds this app's parameters for its prompts */
  pngInfo: Record<string, unknown> | null;
}

export class ComfyClient {
  readonly baseUrl: string;

  constructor(
    baseUrl: string,
    readonly transport: Transport,
    readonly clientId: string = crypto.randomUUID(),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  get socketUrl(): string {
    return `${this.baseUrl.replace(/^http/, "ws")}/ws?clientId=${encodeURIComponent(this.clientId)}`;
  }

  private async send(method: "GET" | "POST", path: string, body?: { contentType: string; data: Uint8Array }) {
    const response = await this.transport.request({
      method,
      url: this.baseUrl + path,
      contentType: body?.contentType,
      body: body?.data,
    });
    return response;
  }

  private async getJson<T>(path: string): Promise<T> {
    const response = await this.send("GET", path);
    const text = textDecoder.decode(response.body);
    if (response.status !== 200) throw new ComfyHttpError(response.status, path, text);
    return JSON.parse(text) as T;
  }

  private async postJson(path: string, payload: unknown) {
    const response = await this.send("POST", path, {
      contentType: "application/json",
      data: textEncoder.encode(JSON.stringify(payload)),
    });
    return { status: response.status, text: textDecoder.decode(response.body) };
  }

  systemStats(): Promise<{ system: { comfyui_version?: string; os?: string }; devices: { name: string; type: string }[] }> {
    return this.getJson("/system_stats");
  }

  objectInfo(nodeClass: string): Promise<Record<string, NodeInfo>> {
    return this.getJson(`/object_info/${encodeURIComponent(nodeClass)}`);
  }

  /** The options of a combo input, e.g. ("CheckpointLoaderSimple", "ckpt_name") → checkpoint file names */
  async comboOptions(nodeClass: string, inputName: string): Promise<string[]> {
    return comboOf((await this.objectInfo(nodeClass))[nodeClass], inputName);
  }

  /** Whether ComfyUI has a node (custom nodes may be missing), with the options of some of its inputs */
  async nodeCombos(nodeClass: string, inputNames: string[]): Promise<{ present: boolean; combos: Record<string, string[]> }> {
    const info = (await this.objectInfo(nodeClass).catch(() => ({}) as Record<string, NodeInfo>))[nodeClass];
    return {
      present: !!info,
      combos: Object.fromEntries(inputNames.map((name) => [name, comboOf(info, name)])),
    };
  }

  /** Embedding names (without extension), as `embedding:NAME` takes them */
  embeddings(): Promise<string[]> {
    return this.getJson("/embeddings");
  }

  /** Queues a graph. Throws PromptValidationError when ComfyUI rejects it. */
  /** `extraPngInfo`: each key is written by SaveImage as a text chunk of the PNG (JSON) */
  async queuePrompt(prompt: ComfyPrompt, promptId?: string, extraPngInfo?: Record<string, unknown>): Promise<string> {
    const { status, text } = await this.postJson("/prompt", {
      prompt,
      client_id: this.clientId,
      ...(promptId ? { prompt_id: promptId } : {}),
      ...(extraPngInfo ? { extra_data: { extra_pnginfo: extraPngInfo } } : {}),
    });
    let data: { prompt_id?: string; error?: { message?: string } | string; node_errors?: Record<string, NodeError> };
    try {
      data = JSON.parse(text);
    } catch {
      throw new ComfyHttpError(status, "/prompt", text);
    }
    if (status !== 200 || !data.prompt_id) {
      const nodeErrors = data.node_errors ?? {};
      const base = typeof data.error === "string" ? data.error : (data.error?.message ?? `HTTP ${status}`);
      const details = describeNodeErrors(nodeErrors);
      throw new PromptValidationError([base, ...details].join("\n"), nodeErrors);
    }
    return data.prompt_id;
  }

  /** Interrupts the given prompt, or whatever is running when no id is given */
  async interrupt(promptId?: string): Promise<void> {
    const { status, text } = await this.postJson("/interrupt", promptId ? { prompt_id: promptId } : {});
    if (status !== 200) throw new ComfyHttpError(status, "/interrupt", text);
  }

  /** Running and waiting prompts. Each entry: [number, prompt_id, prompt, extra_data, outputs, ...] */
  async queue(): Promise<{ running: QueueEntry[]; pending: QueueEntry[] }> {
    const data = await this.getJson<{ queue_running?: unknown[][]; queue_pending?: unknown[][] }>("/queue");
    const entry = (raw: unknown[]): QueueEntry => {
      const extra = (raw[3] ?? {}) as { client_id?: string; extra_pnginfo?: Record<string, unknown> };
      return {
        number: Number(raw[0]),
        promptId: String(raw[1]),
        nodeCount: Object.keys((raw[2] ?? {}) as object).length,
        clientId: extra.client_id ?? null,
        pngInfo: extra.extra_pnginfo ?? null,
      };
    };
    const sorted = (list: unknown[][] | undefined) => (list ?? []).map(entry).sort((a, b) => a.number - b.number);
    return { running: sorted(data.queue_running), pending: sorted(data.queue_pending) };
  }

  /** Removes every waiting prompt (not the running one) */
  async clearQueue(): Promise<void> {
    const { status, text } = await this.postJson("/queue", { clear: true });
    if (status !== 200) throw new ComfyHttpError(status, "/queue", text);
  }

  /** Removes a prompt that is still waiting in the queue */
  async deleteFromQueue(promptId: string): Promise<void> {
    const { status, text } = await this.postJson("/queue", { delete: [promptId] });
    if (status !== 200) throw new ComfyHttpError(status, "/queue", text);
  }

  /** Uploads to ComfyUI's input folder. Returns the name to pass to LoadImage ("subfolder/name"). */
  async uploadImage(data: Uint8Array, filename: string, subfolder = "", contentType = "image/png"): Promise<string> {
    const body = encodeMultipart({
      image: { filename, contentType, data },
      type: "input",
      subfolder,
      overwrite: "true",
    });
    const response = await this.send("POST", "/upload/image", { contentType: body.contentType, data: body.body });
    const text = textDecoder.decode(response.body);
    if (response.status !== 200) throw new ComfyHttpError(response.status, "/upload/image", text);
    const result = JSON.parse(text) as { name: string; subfolder: string };
    // LoadImage takes "subfolder/name" with a forward slash, also on Windows
    return result.subfolder ? `${result.subfolder}/${result.name}` : result.name;
  }

  async viewImage(ref: ImageRef): Promise<{ data: Uint8Array; contentType: string }> {
    const query = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type });
    const response = await this.send("GET", `/view?${query}`);
    if (response.status !== 200) {
      throw new ComfyHttpError(response.status, "/view", textDecoder.decode(response.body));
    }
    return { data: response.body, contentType: response.contentType || "image/png" };
  }

  /** Output images of a finished prompt, by node id */
  async historyImages(promptId: string): Promise<Record<string, ImageRef[]>> {
    const history = await this.getJson<Record<string, { outputs?: Record<string, { images?: ImageRef[] }> }>>(
      `/history/${encodeURIComponent(promptId)}`,
    );
    const outputs = history[promptId]?.outputs ?? {};
    return Object.fromEntries(Object.entries(outputs).map(([node, o]) => [node, o.images ?? []]));
  }
}
