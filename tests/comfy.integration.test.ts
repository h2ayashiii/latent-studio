/**
 * Runs the client and the workflow builder against a real ComfyUI.
 * Skipped unless COMFY_URL is set, e.g.:
 *   COMFY_URL=http://127.0.0.1:8188 COMFY_CHECKPOINT=SDXL/model.safetensors npm run test:integration
 *
 * With a dummy (invalid) checkpoint file, graphs still pass ComfyUI's validation, and
 * execution fails when loading the checkpoint. Set COMFY_EXPECT_IMAGES=1 with a real
 * model to require that images are produced.
 */
import { describe, expect, it } from "vitest";
import { createAddon, createDefaultParams, createStepModule } from "../src/defaults";
import { ComfyClient, PromptValidationError } from "../src/lib/comfy/client";
import { ComfyConnection, ExecutionError } from "../src/lib/comfy/connection";
import { directTransport } from "../src/lib/comfy/transport";
import { buildWorkflow } from "../src/lib/comfy/workflow";
import { filenamePrefix, METADATA_KEY, metadataFor, paramsFromMetadata } from "../src/lib/gallery";

const url = process.env.COMFY_URL;
const checkpoint = process.env.COMFY_CHECKPOINT;
const expectImages = process.env.COMFY_EXPECT_IMAGES === "1";

// 8x8 red PNG
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC",
  ),
  (c) => c.charCodeAt(0),
);

/** tEXt chunks of a PNG: keyword → text */
function pngTextChunks(data: Uint8Array): Record<string, string> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const latin1 = new TextDecoder("latin1");
  const out: Record<string, string> = {};
  for (let pos = 8; pos + 8 <= data.length; ) {
    const length = view.getUint32(pos);
    const type = latin1.decode(data.subarray(pos + 4, pos + 8));
    if (type === "tEXt") {
      const body = data.subarray(pos + 8, pos + 8 + length);
      const nul = body.indexOf(0);
      out[latin1.decode(body.subarray(0, nul))] = latin1.decode(body.subarray(nul + 1));
    }
    pos += 12 + length;
  }
  return out;
}

describe.skipIf(!url)("ComfyUI integration", () => {
  const client = new ComfyClient(url ?? "http://127.0.0.1:8188", directTransport);

  async function firstOption(nodeClass: string, input: string, wanted?: string) {
    const options = await client.comboOptions(nodeClass, input);
    if (wanted) {
      expect(options).toContain(wanted);
      return wanted;
    }
    expect(options.length, `${nodeClass}.${input} has no options`).toBeGreaterThan(0);
    return options[0];
  }

  it("lists models, samplers and schedulers", async () => {
    await client.systemStats();
    await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint);
    expect(await client.comboOptions("KSampler", "sampler_name")).toContain("euler_ancestral");
    expect(await client.comboOptions("KSampler", "scheduler")).toContain("normal");
  });

  it("accepts a text to image graph with every supported step and runs it", async () => {
    const hires = { ...createStepModule("hiresFix"), enabled: true };
    hires.hiresFix = { ...hires.hiresFix, upscaler: await firstOption("UpscaleModelLoader", "model_name") };
    const upscaler = { ...createStepModule("upscaler"), enabled: true };
    upscaler.upscaler = { model: await firstOption("UpscaleModelLoader", "model_name"), scale: 1.5 };
    const latentHires = { ...createStepModule("hiresFix"), enabled: true };

    const params = {
      ...createDefaultParams("textToImage"),
      model: await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint),
      vae: await firstOption("VAELoader", "vae_name"),
      clipSkip: 2,
      width: 512,
      height: 512,
      steps: 2,
      prompt: "integration test",
      modules: [latentHires, hires, upscaler],
    };
    const workflow = buildWorkflow({ kind: "textToImage", params, seed: 123, filenamePrefix: "LatentStudioTest" });

    const connection = new ComfyConnection(client);
    try {
      const progress: string[] = [];
      const result = connection
        .execute(workflow.prompt, {
          outputNodeId: workflow.outputNodeId,
          onNodeStart: (id) => progress.push(id),
        })
        .then(
          (images) => ({ images }),
          (error: unknown) => ({ error }),
        );
      const outcome = await result;
      if ("error" in outcome) {
        // Validation passed (otherwise PromptValidationError); a dummy checkpoint fails to load
        expect(outcome.error).not.toBeInstanceOf(PromptValidationError);
        expect(outcome.error).toBeInstanceOf(ExecutionError);
        expect(expectImages, String(outcome.error)).toBe(false);
        expect(progress.length).toBeGreaterThan(0);
      } else {
        expect(outcome.images.length).toBe(1);
        const image = await client.viewImage(outcome.images[0]);
        expect(image.data.length).toBeGreaterThan(0);
      }
    } finally {
      connection.close();
    }
  }, 600_000);

  it("uploads the input image and accepts an image to image graph", async () => {
    const name = await client.uploadImage(PNG, "integration-test.png", "latent-studio");
    expect(name).toBe("latent-studio/integration-test.png");

    const params = {
      ...createDefaultParams("imageToImage"),
      model: await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint),
      width: 512,
      height: 512,
      steps: 2,
      batchSize: 2,
      modules: [],
    };
    const workflow = buildWorkflow({ kind: "imageToImage", params, seed: 1, inputImageName: name });
    const promptId = await client.queuePrompt(workflow.prompt);
    expect(promptId).toBeTruthy();
    await client.interrupt(promptId);
    await client.deleteFromQueue(promptId);
  });

  it("runs a graph to completion and downloads the output", async () => {
    // No model needed: load the uploaded image, resize it and save it
    const name = await client.uploadImage(PNG, "integration-test.png", "latent-studio");
    const prompt = {
      "1": { class_type: "LoadImage", inputs: { image: name } },
      "2": {
        class_type: "ImageScale",
        inputs: { image: ["1", 0], upscale_method: "nearest-exact", width: 16, height: 16, crop: "disabled" },
      },
      "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "LatentStudioTest/run" } },
    };
    const connection = new ComfyConnection(client);
    try {
      const started: string[] = [];
      const images = await connection.execute(prompt, { outputNodeId: "3", onNodeStart: (id) => started.push(id) });
      expect(images).toHaveLength(1);
      expect(images[0]).toMatchObject({ subfolder: "LatentStudioTest", type: "output" });
      const { data, contentType } = await client.viewImage(images[0]);
      expect(contentType).toBe("image/png");
      expect(Array.from(data.slice(1, 4))).toEqual([0x50, 0x4e, 0x47]); // "PNG"

      // The same graph again is fully cached; images still come back
      const cached = await connection.execute(prompt, { outputNodeId: "3" });
      expect(cached).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  it("writes the app's parameters into the PNG and loads an output image for image to image", async () => {
    const name = await client.uploadImage(PNG, "integration-test.png", "latent-studio");
    const prefix = filenamePrefix();
    const params = { ...createDefaultParams("textToImage"), prompt: "a red square", seed: 99 };
    const connection = new ComfyConnection(client);
    try {
      const save = (image: string) => ({
        "1": { class_type: "LoadImage", inputs: { image } },
        "2": {
          class_type: "ImageScale",
          inputs: { image: ["1", 0], upscale_method: "nearest-exact", width: 12, height: 12, crop: "disabled" },
        },
        "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: prefix } },
      });
      const [first] = await connection.execute(save(name), {
        outputNodeId: "3",
        extraPngInfo: { [METADATA_KEY]: metadataFor("textToImage", params) },
      });
      expect(`${first.subfolder}/`).toBe(prefix.replace(/img$/, ""));
      const { data } = await client.viewImage(first);
      const chunks = pngTextChunks(data);
      expect(Object.keys(chunks)).toContain(METADATA_KEY);
      const meta = JSON.parse(chunks[METADATA_KEY]) as Record<string, unknown>;
      expect(paramsFromMetadata(meta)?.params).toMatchObject({ prompt: "a red square", seed: 99 });

      // LoadImage reads `<path> [output]` from the output folder: no upload to input/
      const outputPath = `${first.subfolder}/${first.filename}`;
      const second = await connection.execute(save(`${outputPath} [output]`), { outputNodeId: "3" });
      expect(second).toHaveLength(1);
      expect(second[0].filename).not.toBe(first.filename);
    } finally {
      connection.close();
    }
  });

  it("accepts LoRA tags resolved against ComfyUI's LoRA list", async () => {
    const loras = await client.comboOptions("LoraLoader", "lora_name");
    const embeddings = await client.embeddings();
    expect(loras.length, "put at least one file in models/loras").toBeGreaterThan(0);
    // Write the first LoRA the short way: file name without folder and extension
    const short = loras[0].replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "");
    const params = {
      ...createDefaultParams("textToImage"),
      model: await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint),
      width: 512,
      height: 512,
      steps: 2,
      prompt: `# test\na cat, <lora:${short}:0.6>`,
      negativePrompt: embeddings[0] ? `embedding:${embeddings[0]}, blurry` : "blurry",
      modules: [],
    };
    const workflow = buildWorkflow({ kind: "textToImage", params, seed: 1, loras, embeddings });
    expect(workflow.warnings).toEqual([]);
    const loader = Object.values(workflow.prompt).find((n) => n.class_type === "LoraLoader")!;
    expect(loras).toContain(loader.inputs.lora_name);
    const promptId = await client.queuePrompt(workflow.prompt);
    expect(promptId).toBeTruthy();
    await client.interrupt(promptId);
    await client.deleteFromQueue(promptId);
  });

  it("accepts the built-in addons and ControlNet with the Canny preprocessor", async () => {
    const image = await client.uploadImage(PNG, "integration-test.png", "latent-studio");
    const controlNet = createAddon("controlNet");
    controlNet.controlNet = {
      ...controlNet.controlNet,
      model: await firstOption("ControlNetLoader", "control_net_name"),
      preprocessor: "canny",
    };
    const addons = [createAddon("freeU"), createAddon("rescaleCfg"), createAddon("pag"), createAddon("sag"), controlNet].map(
      (addon) => ({ ...addon, enabled: true }),
    );
    const params = {
      ...createDefaultParams("textToImage"),
      model: await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint),
      width: 512,
      height: 512,
      steps: 2,
      addons,
      modules: [{ ...createStepModule("hiresFix"), enabled: true }],
    };
    const workflow = buildWorkflow({
      kind: "textToImage",
      params,
      seed: 1,
      addonImages: { [controlNet.id]: image },
    });
    const promptId = await client.queuePrompt(workflow.prompt);
    expect(promptId).toBeTruthy();
    await client.interrupt(promptId);
    await client.deleteFromQueue(promptId);
  });

  it("accepts the refiner, a latent upscale method and wildcard choices", async () => {
    const ckpt = await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint);
    const refiner = { ...createStepModule("refiner"), enabled: true };
    refiner.refiner = { model: ckpt, switchAt: 0.8 };
    const hires = { ...createStepModule("hiresFix"), enabled: true };
    hires.hiresFix = { ...hires.hiresFix, latentMethod: "bislerp" };
    const late = { ...createStepModule("refiner"), enabled: true };
    late.refiner = { model: ckpt, switchAt: 0.7 };
    for (const [kind, modules] of [
      ["textToImage", [refiner, hires, late]],
      ["imageToImage", [refiner]],
    ] as const) {
      const params = {
        ...createDefaultParams(kind),
        model: ckpt,
        width: 512,
        height: 512,
        steps: 4,
        denoise: 0.6,
        prompt: "a {red|blue} square, __color__",
        modules: [...modules],
      };
      const inputImageName =
        kind === "imageToImage" ? await client.uploadImage(PNG, "integration-test.png", "latent-studio") : undefined;
      const workflow = buildWorkflow({ kind, params, seed: 3, inputImageName, wildcards: { color: ["green"] } });
      expect(workflow.expanded?.prompt).toMatch(/^a (red|blue) square, green$/);
      const promptId = await client.queuePrompt(workflow.prompt);
      expect(promptId).toBeTruthy();
      await client.interrupt(promptId);
      await client.deleteFromQueue(promptId);
    }
  });

  it("lists the queue", async () => {
    const queue = await client.queue();
    expect(Array.isArray(queue.running)).toBe(true);
    expect(Array.isArray(queue.pending)).toBe(true);
    await client.clearQueue();
  });

  it.skipIf(process.env.COMFY_CUSTOM_NODES !== "1")(
    "accepts the addons and FaceDetailer that use custom nodes",
    async () => {
      const image = await client.uploadImage(PNG, "integration-test.png", "latent-studio");
      const controlNet = createAddon("controlNet");
      controlNet.controlNet = {
        ...controlNet.controlNet,
        model: await firstOption("ControlNetLoader", "control_net_name"),
        preprocessor: await firstOption("AIO_Preprocessor", "preprocessor", "DepthAnythingV2Preprocessor"),
      };
      const ipAdapter = createAddon("ipAdapter");
      const layerDiffuse = createAddon("layerDiffuse");
      const detailer = { ...createStepModule("faceDetailer"), enabled: true };
      detailer.faceDetailer = { ...detailer.faceDetailer, prompt: "a face" };
      const base = {
        ...createDefaultParams("textToImage"),
        model: await firstOption("CheckpointLoaderSimple", "ckpt_name", checkpoint),
        width: 512,
        height: 512,
        steps: 2,
      };
      const graphs = [
        { ...base, addons: [controlNet, ipAdapter].map((a) => ({ ...a, enabled: true })), modules: [detailer] },
        { ...base, addons: [{ ...layerDiffuse, enabled: true }], modules: [] },
      ];
      for (const params of graphs) {
        const workflow = buildWorkflow({
          kind: "textToImage",
          params,
          seed: 1,
          addonImages: { [controlNet.id]: image, [ipAdapter.id]: image },
        });
        const promptId = await client.queuePrompt(workflow.prompt);
        expect(promptId).toBeTruthy();
        await client.interrupt(promptId);
        await client.deleteFromQueue(promptId);
      }
    },
  );

  it("reports validation errors", async () => {
    const params = {
      ...createDefaultParams("textToImage"),
      model: "missing-model.safetensors",
      sampler: "not-a-sampler",
      modules: [],
    };
    const workflow = buildWorkflow({ kind: "textToImage", params, seed: 1 });
    const error = await client.queuePrompt(workflow.prompt).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PromptValidationError);
    expect((error as Error).message).toContain("CheckpointLoaderSimple");
    expect((error as Error).message).toContain("KSampler");
  });
});
