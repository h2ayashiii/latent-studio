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
import { createDefaultParams, createStepModule } from "../src/defaults";
import { ComfyClient, PromptValidationError } from "../src/lib/comfy/client";
import { ComfyConnection, ExecutionError } from "../src/lib/comfy/connection";
import { directTransport } from "../src/lib/comfy/transport";
import { buildWorkflow } from "../src/lib/comfy/workflow";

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
