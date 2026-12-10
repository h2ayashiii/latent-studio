import { describe, expect, it } from "vitest";
import { createDefaultParams, createStepModule } from "../../../defaults";
import type { GenerationParams } from "../../../types";
import type { ComfyPrompt } from "../client";
import { buildWorkflow, WorkflowError } from "../workflow";

function params(patch: Partial<GenerationParams> = {}): GenerationParams {
  return { ...createDefaultParams("textToImage"), model: "sdxl.safetensors", prompt: "a cat", ...patch };
}

const byClass = (prompt: ComfyPrompt, classType: string) =>
  Object.entries(prompt).filter(([, n]) => n.class_type === classType);

const single = (prompt: ComfyPrompt, classType: string) => {
  const nodes = byClass(prompt, classType);
  expect(nodes, classType).toHaveLength(1);
  return nodes[0];
};

/** Every link must point to an existing node */
function expectLinksValid(prompt: ComfyPrompt) {
  for (const [id, node] of Object.entries(prompt)) {
    for (const value of Object.values(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string") {
        expect(prompt[value[0]], `node ${id} links to missing node ${value[0]}`).toBeDefined();
      }
    }
  }
}

describe("buildWorkflow", () => {
  it("builds text to image", () => {
    const p = params({ modules: [], width: 832, height: 1216, batchSize: 2, steps: 25, cfg: 6.5 });
    const { prompt, outputNodeId, width, height } = buildWorkflow({ kind: "textToImage", params: p, seed: 42 });
    expectLinksValid(prompt);

    const [ckptId, ckpt] = single(prompt, "CheckpointLoaderSimple");
    expect(ckpt.inputs.ckpt_name).toBe("sdxl.safetensors");

    const [latentId, latent] = single(prompt, "EmptyLatentImage");
    expect(latent.inputs).toEqual({ width: 832, height: 1216, batch_size: 2 });

    const [samplerId, sampler] = single(prompt, "KSampler");
    expect(sampler.inputs).toMatchObject({
      seed: 42,
      steps: 25,
      cfg: 6.5,
      sampler_name: "euler_ancestral",
      scheduler: "normal",
      denoise: 1,
      model: [ckptId, 0],
      latent_image: [latentId, 0],
    });

    const encoders = byClass(prompt, "CLIPTextEncode");
    expect(encoders.map(([, n]) => n.inputs.text)).toEqual(["a cat", ""]);
    expect(encoders.every(([, n]) => JSON.stringify(n.inputs.clip) === JSON.stringify([ckptId, 1]))).toBe(true);

    const [decodeId, decode] = single(prompt, "VAEDecode");
    expect(decode.inputs).toEqual({ samples: [samplerId, 0], vae: [ckptId, 2] });
    expect(prompt[outputNodeId].class_type).toBe("SaveImage");
    expect(prompt[outputNodeId].inputs.images).toEqual([decodeId, 0]);
    expect([width, height]).toEqual([832, 1216]);
  });

  it("uses a separate VAE and CLIP skip when set", () => {
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [], vae: "vae.safetensors", clipSkip: 2 }),
      seed: 1,
    });
    expectLinksValid(prompt);
    const [vaeId] = single(prompt, "VAELoader");
    const [skipId, skip] = single(prompt, "CLIPSetLastLayer");
    expect(skip.inputs.stop_at_clip_layer).toBe(-2);
    expect(byClass(prompt, "CLIPTextEncode").every(([, n]) => (n.inputs.clip as string[])[0] === skipId)).toBe(true);
    expect(single(prompt, "VAEDecode")[1].inputs.vae).toEqual([vaeId, 0]);
  });

  it("builds image to image with denoise and batch", () => {
    const p = { ...params({ modules: [], batchSize: 3, denoise: 0.6 }) };
    const { prompt } = buildWorkflow({ kind: "imageToImage", params: p, seed: 7, inputImageName: "latent-studio/in.png" });
    expectLinksValid(prompt);
    const [loadId, load] = single(prompt, "LoadImage");
    expect(load.inputs.image).toBe("latent-studio/in.png");
    const [scaleId, scale] = single(prompt, "ImageScale");
    expect(scale.inputs).toMatchObject({ image: [loadId, 0], width: 1024, height: 1024 });
    const [encodeId, encode] = single(prompt, "VAEEncode");
    expect(encode.inputs.pixels).toEqual([scaleId, 0]);
    const [repeatId, repeat] = single(prompt, "RepeatLatentBatch");
    expect(repeat.inputs).toEqual({ samples: [encodeId, 0], amount: 3 });
    const [, sampler] = single(prompt, "KSampler");
    expect(sampler.inputs).toMatchObject({ denoise: 0.6, latent_image: [repeatId, 0] });
    expect(byClass(prompt, "EmptyLatentImage")).toHaveLength(0);
  });

  it("applies latent HiresFix then a model upscaler in order", () => {
    const hires = { ...createStepModule("hiresFix"), enabled: true };
    hires.hiresFix = { scale: 1.5, steps: 12, denoise: 0.45, upscaler: "latent" };
    const upscaler = { ...createStepModule("upscaler"), enabled: true };
    upscaler.upscaler = { model: "4x.pth", scale: 2 };

    const { prompt, width, height, nodeLabels } = buildWorkflow({
      kind: "textToImage",
      params: params({ width: 1000, height: 600, modules: [hires, upscaler] }),
      seed: 5,
    });
    expectLinksValid(prompt);

    const samplers = byClass(prompt, "KSampler");
    expect(samplers).toHaveLength(2);
    const [latentUpscaleId, latentUpscale] = single(prompt, "LatentUpscale");
    // 1000 is rounded to 1000, 600 → 600; times 1.5 → 1504 x 904 (multiples of 8)
    expect(latentUpscale.inputs).toMatchObject({ width: 1504, height: 904, samples: [samplers[0][0], 0] });
    expect(samplers[1][1].inputs).toMatchObject({ steps: 12, denoise: 0.45, latent_image: [latentUpscaleId, 0] });

    const [upscaleId, upscale] = single(prompt, "ImageUpscaleWithModel");
    const [decodeId] = single(prompt, "VAEDecode");
    expect(upscale.inputs.image).toEqual([decodeId, 0]);
    const [, resize] = single(prompt, "ImageScale");
    expect(resize.inputs).toMatchObject({ image: [upscaleId, 0], width: 3008, height: 1808 });
    expect([width, height]).toEqual([3008, 1808]);
    expect(Object.values(nodeLabels)).toEqual(["Sampler", "HiresFix", "Upscaler"]);
  });

  it("decodes and re-encodes for a model-based HiresFix", () => {
    const hires = { ...createStepModule("hiresFix"), enabled: true };
    hires.hiresFix = { scale: 2, steps: 10, denoise: 0.5, upscaler: "RealESRGAN_x4plus.pth" };
    const { prompt } = buildWorkflow({ kind: "textToImage", params: params({ width: 512, height: 512, modules: [hires] }), seed: 1 });
    expectLinksValid(prompt);
    expect(byClass(prompt, "VAEDecode")).toHaveLength(2);
    const [encodeId] = single(prompt, "VAEEncode");
    const [, second] = byClass(prompt, "KSampler");
    expect(second[1].inputs.latent_image).toEqual([encodeId, 0]);
    expect(single(prompt, "ImageScale")[1].inputs).toMatchObject({ width: 1024, height: 1024 });
  });

  it("skips disabled steps and reports unsupported ones", () => {
    const face = { ...createStepModule("faceDetailer"), enabled: true };
    const { prompt, skippedSteps } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [createStepModule("hiresFix"), face] }),
      seed: 1,
    });
    expect(byClass(prompt, "KSampler")).toHaveLength(1);
    expect(skippedSteps).toEqual(["faceDetailer"]);
  });

  it("requires a model and, for image to image, an input image", () => {
    expect(() => buildWorkflow({ kind: "textToImage", params: params({ model: "" }), seed: 1 })).toThrow(WorkflowError);
    expect(() => buildWorkflow({ kind: "imageToImage", params: params(), seed: 1 })).toThrow(WorkflowError);
  });
});

describe("buildWorkflow with prompt syntax", () => {
  const loras = ["SDXL/detail.safetensors", "style.safetensors"];

  it("chains LoRA loaders between the checkpoint and the sampler and CLIP", () => {
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({
        modules: [],
        clipSkip: 2,
        prompt: "# comment\na cat, <lora:detail:0.7>, <lora:style:0.5:1>\nsmile",
        negativePrompt: "blurry",
      }),
      seed: 1,
      loras,
    });
    expectLinksValid(prompt);
    const [ckptId] = single(prompt, "CheckpointLoaderSimple");
    const loaders = byClass(prompt, "LoraLoader");
    expect(loaders.map(([, n]) => n.inputs)).toEqual([
      { model: [ckptId, 0], clip: [ckptId, 1], lora_name: "SDXL/detail.safetensors", strength_model: 0.7, strength_clip: 0.7 },
      { model: [loaders[0][0], 0], clip: [loaders[0][0], 1], lora_name: "style.safetensors", strength_model: 0.5, strength_clip: 1 },
    ]);
    const last = loaders[1][0];
    expect(single(prompt, "KSampler")[1].inputs.model).toEqual([last, 0]);
    // CLIP skip comes after the LoRAs
    expect(single(prompt, "CLIPSetLastLayer")[1].inputs.clip).toEqual([last, 1]);
    expect(byClass(prompt, "CLIPTextEncode").map(([, n]) => n.inputs.text)).toEqual(["a cat\nsmile", "blurry"]);
  });

  it("stops on unknown or malformed LoRAs and warns about the rest", () => {
    const build = (prompt: string, negativePrompt = "") =>
      buildWorkflow({
        kind: "textToImage",
        params: params({ modules: [], prompt, negativePrompt }),
        seed: 1,
        loras,
        embeddings: ["EasyNegative"],
      });
    expect(() => build("<lora:missing>")).toThrow("LoRA not found: missing");
    expect(() => build("<lora:style:x>")).toThrow("Invalid weight");
    const { warnings, prompt } = build("a cat embedding:unknown", "<lora:style> embedding:easynegative");
    expect(warnings).toEqual(["LoRA tags in the negative prompt are ignored", "Embedding not found: unknown"]);
    expect(byClass(prompt, "LoraLoader")).toHaveLength(0);
  });

  it("uses names as written when the LoRA list is not known", () => {
    const { prompt } = buildWorkflow({ kind: "textToImage", params: params({ modules: [], prompt: "<lora:x>" }), seed: 1 });
    expect(single(prompt, "LoraLoader")[1].inputs.lora_name).toBe("x");
  });
});
