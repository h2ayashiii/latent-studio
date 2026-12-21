import { describe, expect, it } from "vitest";
import { createAddon, createDefaultParams, createStepModule, inferClipType } from "../../../defaults";
import type { Addon, AddonType, GenerationParams } from "../../../types";
import type { ComfyPrompt } from "../client";
import { applyStyle, applyStyles, buildWorkflow, WorkflowError } from "../workflow";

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

  it("uses a separate VAE, Text Encoder, and CLIP skip when set", () => {
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [], textEncoder: "clip_l.safetensors", vae: "vae.safetensors", clipSkip: 2 }),
      seed: 1,
    });
    expectLinksValid(prompt);
    const [clipId, clip] = single(prompt, "CLIPLoader");
    expect(clip.inputs).toEqual({ clip_name: "clip_l.safetensors", type: "stable_diffusion" });
    const [vaeId] = single(prompt, "VAELoader");
    const [skipId, skip] = single(prompt, "CLIPSetLastLayer");
    expect(skip.inputs.clip).toEqual([clipId, 0]);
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
    hires.hiresFix = { scale: 1.5, steps: 12, denoise: 0.45, upscaler: "latent", latentMethod: "bislerp" };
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
    expect(latentUpscale.inputs).toMatchObject({ upscale_method: "bislerp", width: 1504, height: 904, samples: [samplers[0][0], 0] });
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
    hires.hiresFix = { ...hires.hiresFix, scale: 2, steps: 10, denoise: 0.5, upscaler: "RealESRGAN_x4plus.pth" };
    const { prompt } = buildWorkflow({ kind: "textToImage", params: params({ width: 512, height: 512, modules: [hires] }), seed: 1 });
    expectLinksValid(prompt);
    expect(byClass(prompt, "VAEDecode")).toHaveLength(2);
    const [encodeId] = single(prompt, "VAEEncode");
    const [, second] = byClass(prompt, "KSampler");
    expect(second[1].inputs.latent_image).toEqual([encodeId, 0]);
    expect(single(prompt, "ImageScale")[1].inputs).toMatchObject({ width: 1024, height: 1024 });
  });

  it("skips disabled steps", () => {
    const { prompt, skippedSteps } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [createStepModule("hiresFix"), createStepModule("faceDetailer")] }),
      seed: 1,
    });
    expect(byClass(prompt, "KSampler")).toHaveLength(1);
    expect(byClass(prompt, "FaceDetailer")).toHaveLength(0);
    expect(skippedSteps).toEqual([]);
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

const image = { name: "hint.png", url: "data:", width: 8, height: 8 };

function addon(type: AddonType, patch: Partial<Addon> = {}): Addon {
  return { ...createAddon(type), ...patch };
}

const linkTo = (value: unknown) => (value as [string, number])[0];

describe("addons", () => {
  it("chains model patches in the list order and uses the patched model everywhere", () => {
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({
        addons: [addon("freeU"), addon("rescaleCfg"), addon("pag"), addon("sag"), addon("freeU", { enabled: false })],
      }),
      seed: 1,
    });
    expectLinksValid(prompt);
    const [freeUId, freeU] = single(prompt, "FreeU_V2");
    expect(freeU.inputs).toMatchObject({ b1: 1.3, b2: 1.4, s1: 0.9, s2: 0.2 });
    const [rescaleId, rescale] = single(prompt, "RescaleCFG");
    expect(linkTo(rescale.inputs.model)).toBe(freeUId);
    const [pagId, pag] = single(prompt, "PerturbedAttentionGuidance");
    expect(linkTo(pag.inputs.model)).toBe(rescaleId);
    const [sagId, sag] = single(prompt, "SelfAttentionGuidance");
    expect(linkTo(sag.inputs.model)).toBe(pagId);
    expect(sag.inputs).toMatchObject({ scale: 0.5, blur_sigma: 2 });
    expect(linkTo(single(prompt, "KSampler")[1].inputs.model)).toBe(sagId);
  });

  it("applies ControlNets to the conditioning, with a preprocessor when asked", () => {
    const cn1 = addon("controlNet", { controlNet: { ...createAddon("controlNet").controlNet, model: "depth.safetensors", image, preprocessor: "DepthAnythingPreprocessor" } });
    const cn2 = addon("controlNet", { controlNet: { ...createAddon("controlNet").controlNet, model: "canny.safetensors", image, preprocessor: "canny", strength: 0.6 } });
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({ addons: [cn1, cn2], modules: [{ ...createStepModule("hiresFix"), enabled: true }] }),
      seed: 1,
      addonImages: { [cn1.id]: "latent-studio/a.png", [cn2.id]: "b.png [output]" },
    });
    expectLinksValid(prompt);
    const applies = byClass(prompt, "ControlNetApplyAdvanced");
    expect(applies).toHaveLength(2);
    const [firstId] = applies[0];
    const [secondId, second] = applies[1];
    expect(linkTo(second.inputs.positive)).toBe(firstId);
    expect(second.inputs.strength).toBe(0.6);
    expect(single(prompt, "AIO_Preprocessor")[1].inputs).toMatchObject({ preprocessor: "DepthAnythingPreprocessor", resolution: 512 });
    single(prompt, "Canny");
    expect(byClass(prompt, "LoadImage").map(([, n]) => n.inputs.image)).toEqual(["latent-studio/a.png", "b.png [output]"]);
    // Both samplers (base and HiresFix) use the ControlNet conditioning
    for (const [, sampler] of byClass(prompt, "KSampler")) {
      expect(sampler.inputs.positive).toEqual([secondId, 0]);
      expect(sampler.inputs.negative).toEqual([secondId, 1]);
    }
  });

  it("adds IPAdapter after the loader preset", () => {
    const ip = addon("ipAdapter", { ipAdapter: { ...createAddon("ipAdapter").ipAdapter, image, weight: 0.8 } });
    const { prompt } = buildWorkflow({ kind: "textToImage", params: params({ addons: [ip] }), seed: 1, addonImages: { [ip.id]: "x.png" } });
    expectLinksValid(prompt);
    const [loaderId, loader] = single(prompt, "IPAdapterUnifiedLoader");
    expect(loader.inputs.preset).toBe("PLUS (high strength)");
    const [ipId, adv] = single(prompt, "IPAdapterAdvanced");
    expect(adv.inputs).toMatchObject({ ipadapter: [loaderId, 1], model: [loaderId, 0], weight: 0.8, weight_type: "linear" });
    expect(linkTo(single(prompt, "KSampler")[1].inputs.model)).toBe(ipId);
  });

  it("asks for images and for custom nodes that ComfyUI lacks", () => {
    const ip = addon("ipAdapter");
    expect(() => buildWorkflow({ kind: "textToImage", params: params({ addons: [ip] }), seed: 1 })).toThrow(/select an image/);
    const nodes = { AIO_Preprocessor: true, IPAdapterAdvanced: false, FaceDetailer: true, UltralyticsDetectorProvider: true, LayeredDiffusionApply: true };
    expect(() =>
      buildWorkflow({ kind: "textToImage", params: params({ addons: [ip] }), seed: 1, nodes, addonImages: { [ip.id]: "x.png" } }),
    ).toThrow(/ComfyUI_IPAdapter_plus/);
    const cn = addon("controlNet", { controlNet: { ...createAddon("controlNet").controlNet, image } });
    expect(() => buildWorkflow({ kind: "textToImage", params: params({ addons: [cn] }), seed: 1, addonImages: { [cn.id]: "x" } })).toThrow(
      /ControlNet model/,
    );
  });

  it("decodes Layer Diffuse transparency at the end, or warns when an image step comes last", () => {
    const ld = addon("layerDiffuse");
    const built = buildWorkflow({ kind: "textToImage", params: params({ addons: [ld, addon("freeU")] }), seed: 1 });
    expectLinksValid(built.prompt);
    const [applyId, apply] = single(built.prompt, "LayeredDiffusionApply");
    expect(linkTo(apply.inputs.model)).toBe(single(built.prompt, "FreeU_V2")[0]);
    expect(linkTo(single(built.prompt, "KSampler")[1].inputs.model)).toBe(applyId);
    const [decodeId, decode] = single(built.prompt, "LayeredDiffusionDecodeRGBA");
    expect(decode.inputs.sd_version).toBe("SDXL");
    expect(linkTo(built.prompt[built.outputNodeId].inputs.images)).toBe(decodeId);

    const up = { ...createStepModule("upscaler"), enabled: true };
    up.upscaler = { ...up.upscaler, model: "4x.pth" };
    const upscaled = buildWorkflow({
      kind: "textToImage",
      params: params({ addons: [ld], modules: [up] }),
      seed: 1,
    });
    expect(byClass(upscaled.prompt, "LayeredDiffusionDecodeRGBA")).toHaveLength(0);
    expect(upscaled.warnings.join()).toMatch(/not transparent/);
  });
});

describe("FaceDetailer", () => {
  it("details the image with the detector, the model and the prompt without ControlNet", () => {
    const face = { ...createStepModule("faceDetailer"), enabled: true };
    face.faceDetailer = { ...face.faceDetailer, detector: "bbox/face_yolov8m.pt", sam: "sam_vit_b.pth", prompt: "smiling face" };
    const up = { ...createStepModule("upscaler"), enabled: true };
    up.upscaler = { ...up.upscaler, model: "4x.pth" };
    const cn = addon("controlNet", { controlNet: { ...createAddon("controlNet").controlNet, model: "c.safetensors", image } });
    const { prompt, nodeLabels } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [face, up], addons: [cn] }),
      seed: 7,
      addonImages: { [cn.id]: "x.png" },
    });
    expectLinksValid(prompt);
    const [detectorId] = single(prompt, "UltralyticsDetectorProvider");
    const [samId] = single(prompt, "SAMLoader");
    const [faceId, node] = single(prompt, "FaceDetailer");
    expect(node.inputs).toMatchObject({ bbox_detector: [detectorId, 0], sam_model_opt: [samId, 0], seed: 7, denoise: 0.4, guide_size: 512 });
    const facePrompt = byClass(prompt, "CLIPTextEncode").find(([, n]) => n.inputs.text === "smiling face");
    expect(facePrompt).toBeDefined();
    expect(linkTo(node.inputs.positive)).toBe(facePrompt![0]);
    expect(prompt[linkTo(node.inputs.negative)].class_type).toBe("CLIPTextEncode");
    expect(linkTo(node.inputs.image)).toBe(single(prompt, "VAEDecode")[0]);
    // The upscaler after it works on its image
    expect(linkTo(single(prompt, "ImageUpscaleWithModel")[1].inputs.image)).toBe(faceId);
    expect(nodeLabels[faceId]).toBe("FaceDetailer");
  });
});

describe("styles", () => {
  it("replaces {prompt} or appends", () => {
    expect(applyStyle("{prompt}, cinematic", "a cat")).toBe("a cat, cinematic");
    expect(applyStyle("watercolor", "a cat")).toBe("a cat, watercolor");
    expect(applyStyle("watercolor", "")).toBe("watercolor");
    expect(applyStyle("", "a cat")).toBe("a cat");
    expect(
      applyStyles(
        [
          { name: "a", prompt: "photo of {prompt}", negativePrompt: "cartoon" },
          { name: "b", prompt: "{prompt}, 35mm", negativePrompt: "{prompt}, blurry" },
        ],
        "a cat",
        "lowres",
      ),
    ).toEqual({ prompt: "photo of a cat, 35mm", negativePrompt: "lowres, cartoon, blurry" });
  });

  it("are applied before LoRA tags are read", () => {
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({ prompt: "a cat", styles: [{ name: "s", prompt: "{prompt} <lora:detail:0.5>", negativePrompt: "" }] }),
      seed: 1,
      loras: ["detail.safetensors"],
    });
    expect(single(prompt, "LoraLoader")[1].inputs.strength_model).toBe(0.5);
    expect(byClass(prompt, "CLIPTextEncode").map(([, n]) => n.inputs.text)).toContain("a cat");
  });
});

describe("wildcards and choices", () => {
  const wildcards = { color: ["red", "blue"] };
  const texts = (prompt: ReturnType<typeof buildWorkflow>["prompt"]) =>
    byClass(prompt, "CLIPTextEncode").map(([, n]) => n.inputs.text as string);

  it("expands them from the seed and reports the expanded prompts", () => {
    const request = {
      kind: "textToImage" as const,
      params: params({ prompt: "a __color__ {cat|dog}", negativePrompt: "blurry" }),
      seed: 7,
      wildcards,
    };
    const a = buildWorkflow(request);
    expect(texts(a.prompt)[0]).toMatch(/^a (red|blue) (cat|dog)$/);
    expect(a.expanded?.prompt).toBe(texts(a.prompt)[0]);
    expect(a.expanded?.negativePrompt).toBe("blurry");
    expect(buildWorkflow(request).expanded).toEqual(a.expanded);
    expect(buildWorkflow({ ...request, params: params({ prompt: "a cat" }) }).expanded).toBeNull();
  });

  it("stops on a missing wildcard file", () => {
    expect(() =>
      buildWorkflow({ kind: "textToImage", params: params({ prompt: "__nope__" }), seed: 1, wildcards }),
    ).toThrow(WorkflowError);
  });
});

describe("refiner", () => {
  const refiner = (switchAt = 0.8) => {
    const step = { ...createStepModule("refiner"), enabled: true };
    step.refiner = { model: "SDXL/refiner.safetensors", switchAt };
    return step;
  };

  it("splits the steps between the main model and the refiner", () => {
    const { prompt, nodeLabels } = buildWorkflow({
      kind: "textToImage",
      params: params({ steps: 30, modules: [refiner()] }),
      seed: 9,
    });
    expectLinksValid(prompt);
    expect(byClass(prompt, "KSampler")).toHaveLength(0);
    const [base, ref] = byClass(prompt, "KSamplerAdvanced").map(([, n]) => n.inputs);
    expect(base).toMatchObject({ add_noise: "enable", steps: 30, start_at_step: 0, end_at_step: 24, return_with_leftover_noise: "enable", noise_seed: 9 });
    expect(ref).toMatchObject({ add_noise: "disable", steps: 30, start_at_step: 24, end_at_step: 10000 });
    const loaders = byClass(prompt, "CheckpointLoaderSimple").map(([id, n]) => [id, n.inputs.ckpt_name]);
    const refinerLoader = loaders.find(([, name]) => name === "SDXL/refiner.safetensors")![0];
    expect((ref.model as unknown[])[0]).toBe(refinerLoader);
    expect(Object.values(nodeLabels)).toEqual(["Sampler", "Refiner"]);
  });

  it("keeps the image to image denoise", () => {
    const { prompt } = buildWorkflow({
      kind: "imageToImage",
      params: params({ steps: 20, denoise: 0.5, modules: [refiner(0.5)] }),
      seed: 1,
      inputImageName: "in.png",
    });
    const [base, ref] = byClass(prompt, "KSamplerAdvanced").map(([, n]) => n.inputs);
    expect(base).toMatchObject({ steps: 40, start_at_step: 20, end_at_step: 30 });
    expect(ref).toMatchObject({ start_at_step: 30 });
  });

  it("refines the result when it comes after other steps", () => {
    const hires = { ...createStepModule("hiresFix"), enabled: true };
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [hires, refiner(0.75)] }),
      seed: 1,
    });
    expectLinksValid(prompt);
    const samplers = byClass(prompt, "KSampler");
    expect(samplers).toHaveLength(3);
    expect(samplers[2][1].inputs.denoise).toBe(0.25);
  });

  it("needs a model", () => {
    const step = refiner();
    step.refiner.model = "";
    expect(() => buildWorkflow({ kind: "textToImage", params: params({ modules: [step] }), seed: 1 })).toThrow(
      WorkflowError,
    );
  });
});

describe("anima workflow", () => {
  const animaParams = (patch: Partial<GenerationParams> = {}): GenerationParams => ({
    ...createDefaultParams("textToImage"),
    workflow: "anima",
    model: "Anima/anima-preview2.safetensors",
    textEncoder: "qwen_3_06b_base.safetensors",
    vae: "qwen_image_vae.safetensors",
    sampler: "er_sde",
    scheduler: "simple",
    steps: 30,
    cfg: 4,
    prompt: "masterpiece, 1girl",
    negativePrompt: "worst quality",
    modules: [],
    ...patch,
  });

  it("builds UNETLoader, CLIPLoader, VAELoader, ModelOnly LoRA and ignores clipSkip", () => {
    const flow = { ...createAddon("flowShift"), flowShift: { shift: 2.5 } };
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: animaParams({
        weightDtype: "fp8_e4m3fn",
        clipDevice: "cpu",
        clipSkip: 2,
        prompt: "masterpiece, <lora:style:0.8>",
        addons: [flow],
      }),
      seed: 123,
    });
    expectLinksValid(prompt);
    expect(byClass(prompt, "CheckpointLoaderSimple")).toHaveLength(0);
    expect(byClass(prompt, "CLIPSetLastLayer")).toHaveLength(0);
    expect(byClass(prompt, "LoraLoader")).toHaveLength(0);

    const [unetId, unet] = single(prompt, "UNETLoader");
    expect(unet.inputs).toEqual({
      unet_name: "Anima/anima-preview2.safetensors",
      weight_dtype: "fp8_e4m3fn",
    });

    const [clipId, clip] = single(prompt, "CLIPLoader");
    expect(clip.inputs).toEqual({
      clip_name: "qwen_3_06b_base.safetensors",
      type: "stable_diffusion",
      device: "cpu",
    });

    const [vaeId, vae] = single(prompt, "VAELoader");
    expect(vae.inputs).toEqual({ vae_name: "qwen_image_vae.safetensors" });

    const [loraId, lora] = single(prompt, "LoraLoaderModelOnly");
    expect(lora.inputs).toEqual({ model: [unetId, 0], lora_name: "style", strength_model: 0.8 });

    const [shiftId, shift] = single(prompt, "ModelSamplingAuraFlow");
    expect(shift.inputs).toEqual({ model: [loraId, 0], shift: 2.5 });

    const [, sampler] = single(prompt, "KSampler");
    expect(sampler.inputs.model).toEqual([shiftId, 0]);
    expect(sampler.inputs.sampler_name).toBe("er_sde");
    expect(sampler.inputs.scheduler).toBe("simple");

    const texts = byClass(prompt, "CLIPTextEncode");
    expect(texts).toHaveLength(2);
    for (const [, node] of texts) {
      expect(node.inputs.clip).toEqual([clipId, 0]);
    }
    const [, decode] = single(prompt, "VAEDecode");
    expect(decode.inputs.vae).toEqual([vaeId, 0]);
  });

  it("supports image to image with VAEEncode using VAELoader", () => {
    const { prompt } = buildWorkflow({
      kind: "imageToImage",
      params: animaParams({ denoise: 0.65 }),
      seed: 10,
      inputImageName: "ref.png",
    });
    expectLinksValid(prompt);
    const [vaeId] = single(prompt, "VAELoader");
    const [, encode] = single(prompt, "VAEEncode");
    expect(encode.inputs.vae).toEqual([vaeId, 0]);
  });

  it("requires text encoder and VAE", () => {
    expect(() =>
      buildWorkflow({ kind: "textToImage", params: animaParams({ textEncoder: "" }), seed: 1 }),
    ).toThrow(WorkflowError);
    expect(() =>
      buildWorkflow({ kind: "textToImage", params: animaParams({ vae: "" }), seed: 1 }),
    ).toThrow(WorkflowError);
  });

  it("rejects SD-only addons and refiner, and warns on Latent HiresFix", () => {
    const freeU = createAddon("freeU");
    expect(() =>
      buildWorkflow({ kind: "textToImage", params: animaParams({ addons: [freeU] }), seed: 1 }),
    ).toThrow(WorkflowError);

    const refiner = { ...createStepModule("refiner"), enabled: true };
    refiner.refiner = { model: "SDXL/refiner.safetensors", switchAt: 0.8 };
    expect(() =>
      buildWorkflow({ kind: "textToImage", params: animaParams({ modules: [refiner] }), seed: 1 }),
    ).toThrow(WorkflowError);

    const hires = { ...createStepModule("hiresFix"), enabled: true };
    const { warnings } = buildWorkflow({
      kind: "textToImage",
      params: animaParams({ modules: [hires] }),
      seed: 1,
    });
    expect(warnings.some((w) => w.includes("Latent upscaling"))).toBe(true);
  });

  it("supports CFGZeroStar on both SD/SDXL and Anima, and restricts Kohya Deep Shrink to SD/SDXL", () => {
    const cfgZero = createAddon("cfgZeroStar");
    const shrink = createAddon("kohyaDeepShrink");

    const sd = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [], addons: [shrink, cfgZero] }),
      seed: 1,
    });
    expectLinksValid(sd.prompt);
    const [shrinkId, shrinkNode] = single(sd.prompt, "PatchModelAddDownscale");
    expect(shrinkNode.inputs).toMatchObject({
      block_number: 3,
      downscale_factor: 2,
      start_percent: 0,
      end_percent: 0.35,
      downscale_after_skip: true,
      downscale_method: "bicubic",
      upscale_method: "bicubic",
    });
    const [cfgId, cfgNode] = single(sd.prompt, "CFGZeroStar");
    expect(cfgNode.inputs.model).toEqual([shrinkId, 0]);
    expect(single(sd.prompt, "KSampler")[1].inputs.model).toEqual([cfgId, 0]);

    const anima = buildWorkflow({
      kind: "textToImage",
      params: animaParams({ addons: [cfgZero] }),
      seed: 1,
    });
    expectLinksValid(anima.prompt);
    single(anima.prompt, "CFGZeroStar");

    expect(() =>
      buildWorkflow({ kind: "textToImage", params: animaParams({ addons: [shrink] }), seed: 1 }),
    ).toThrow(WorkflowError);
  });

  it("supports CLIPLoader type selection and inference for Krea 2 and MOSS-Image", () => {
    expect(inferClipType("krea2_turbo_fp8_scaled.safetensors")).toBe("krea2");
    expect(inferClipType("moss_image_sft_int8.safetensors")).toBe("moss_image");
    expect(inferClipType("Anima/anima-preview2.safetensors", "qwen_3_06b_base.safetensors")).toBe("stable_diffusion");

    const krea = buildWorkflow({
      kind: "textToImage",
      params: animaParams({
        model: "krea2_turbo_fp8_scaled.safetensors",
        textEncoder: "qwen3vl_4b_fp8_scaled.safetensors",
        clipType: "krea2",
        vae: "qwen_image_vae.safetensors",
        steps: 8,
        cfg: 1,
        sampler: "euler",
      }),
      seed: 1,
    });
    expectLinksValid(krea.prompt);
    expect(single(krea.prompt, "CLIPLoader")[1].inputs).toEqual({
      clip_name: "qwen3vl_4b_fp8_scaled.safetensors",
      type: "krea2",
    });

    const moss = buildWorkflow({
      kind: "textToImage",
      params: animaParams({
        model: "moss_image_sft_int8.safetensors",
        textEncoder: "qwen3.5_9b_int8.safetensors",
        clipType: "moss_image",
        vae: "flux2-vae.safetensors",
      }),
      seed: 2,
    });
    expectLinksValid(moss.prompt);
    expect(single(moss.prompt, "CLIPLoader")[1].inputs).toEqual({
      clip_name: "qwen3.5_9b_int8.safetensors",
      type: "moss_image",
    });
  });

  it("keeps latent state after saveIntermediate so following steps do not re-encode", () => {
    const saveMid = { ...createStepModule("saveIntermediate"), enabled: true };
    const hires = { ...createStepModule("hiresFix"), enabled: true };
    const { prompt } = buildWorkflow({
      kind: "textToImage",
      params: params({ modules: [saveMid, hires] }),
      seed: 7,
    });
    expectLinksValid(prompt);
    // Latent upscale after saveIntermediate should stay in latent space (no extra VAEEncode)
    expect(byClass(prompt, "VAEEncode")).toHaveLength(0);
    expect(byClass(prompt, "SaveImage")).toHaveLength(2);
    expect(byClass(prompt, "LatentUpscale")).toHaveLength(1);
  });

  it("strips comment lines before expanding choices and wildcards", () => {
    const withComment = buildWorkflow({
      kind: "textToImage",
      params: params({
        prompt: "# {red|blue} __missing__\n{cat|dog}",
        modules: [],
      }),
      seed: 12345,
      wildcards: { color: ["green"] },
    });
    const withoutComment = buildWorkflow({
      kind: "textToImage",
      params: params({
        prompt: "{cat|dog}",
        modules: [],
      }),
      seed: 12345,
      wildcards: { color: ["green"] },
    });
    expect(withComment.expanded?.prompt).toBe(withoutComment.expanded?.prompt);
    expect(withComment.expanded?.prompt).toMatch(/^(cat|dog)$/);
    expect(withComment.warnings).toEqual([]);
  });
});
