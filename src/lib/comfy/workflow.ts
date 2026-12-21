import type { Addon, AddonType, GenerationParams, PromptStyle, ProjectKind, StepModule, StepModuleType } from "../../types";
import { ADDON_LABELS } from "../../defaults";
import { OPTIONAL_NODES, type OptionalNode } from "./nodes";
import { embeddingExists, parsePrompt, resolveModelName } from "../prompt/parse";
import { expandRandom, hasRandomParts, seededRandom, WildcardError, type WildcardFiles } from "../prompt/wildcards";
import type { ComfyPrompt } from "./client";

const ANIMA_UNSUPPORTED_ADDONS = new Set<AddonType>([
  "freeU",
  "kohyaDeepShrink",
  "controlNet",
  "ipAdapter",
  "layerDiffuse",
  "pag",
  "sag",
]);

export function isAnimaWorkflow(workflow: string | undefined): boolean {
  return workflow === "anima";
}

export function isAddonSupported(type: AddonType, workflow: string | undefined): boolean {
  return !isAnimaWorkflow(workflow) || !ANIMA_UNSUPPORTED_ADDONS.has(type);
}

export function isStepSupported(type: StepModuleType, workflow: string | undefined): boolean {
  return !isAnimaWorkflow(workflow) || type !== "refiner";
}

/** An output of a node: [node id, output index] */
export type Link = [string, number];

/** Collects nodes and hands out sequential ids */
export class GraphBuilder {
  private readonly nodes: ComfyPrompt = {};
  private nextId = 1;

  add(classType: string, inputs: Record<string, unknown>, title?: string): string {
    const id = String(this.nextId++);
    this.nodes[id] = { class_type: classType, inputs, ...(title ? { _meta: { title } } : {}) };
    return id;
  }

  build(): ComfyPrompt {
    return structuredClone(this.nodes);
  }
}

export const out = (nodeId: string, index = 0): Link => [nodeId, index];

export interface WorkflowRequest {
  kind: ProjectKind;
  params: GenerationParams;
  /** Seed of the first image; the batch uses consecutive noise from it */
  seed: number;
  /** Name of the uploaded input image as LoadImage takes it (image to image only) */
  inputImageName?: string;
  filenamePrefix?: string;
  /** LoRA files ComfyUI has, to resolve names written in the prompt. Without it names are used as written. */
  loras?: string[];
  /** Embedding names ComfyUI has, to warn about missing ones */
  embeddings?: string[];
  /** Uploaded images of addons (ControlNet, IPAdapter) as LoadImage takes them, by addon id */
  addonImages?: Record<string, string>;
  /** Wildcard files (`__name__`); null or missing where they cannot be read */
  wildcards?: WildcardFiles | null;
  /** Custom nodes ComfyUI has. Without it all are assumed to be there. */
  nodes?: Record<OptionalNode, boolean>;
}

export interface BuiltWorkflow {
  prompt: ComfyPrompt;
  /** The SaveImage node holding the result */
  outputNodeId: string;
  /** Human readable labels for nodes that report progress (samplers, upscalers) */
  nodeLabels: Record<string, string>;
  /** Final image size */
  width: number;
  height: number;
  /** Enabled steps that are not supported yet and were skipped */
  skippedSteps: StepModule["type"][];
  /** Problems that did not stop the build (e.g. a missing embedding) */
  warnings: string[];
  /** The prompts after styles, wildcards and choices; null when they had no random parts */
  expanded: { prompt: string; negativePrompt: string } | null;
}

export class WorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowError";
  }
}

const LATENT_UPSCALER = "latent";
/** ControlNet preprocessor that uses ComfyUI's own Canny node */
export const CANNY_PREPROCESSOR = "canny";

/** A style's prompt: `{prompt}` is replaced, otherwise the style is appended */
export function applyStyle(template: string, prompt: string): string {
  const t = template.trim();
  if (!t) return prompt;
  if (t.includes("{prompt}")) return t.split("{prompt}").join(prompt);
  return prompt.trim() ? `${prompt.trimEnd()}, ${t}` : t;
}

function stripCommentLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*(#|\/\/)/.test(line))
    .join("\n");
}

/**
 * Styles, then the prompt syntax (LoRA tags, comments). Throws a WorkflowError for syntax errors;
 * returns the warnings. Also used for simulated generation, which has no graph.
 */
export function preparePrompts(
  params: Pick<GenerationParams, "styles" | "prompt" | "negativePrompt">,
  random?: { seed: number; wildcards: WildcardFiles | null },
) {
  const styled = applyStyles(params.styles ?? [], params.prompt, params.negativePrompt);
  const activePrompt = stripCommentLines(styled.prompt);
  const activeNegative = stripCommentLines(styled.negativePrompt);
  // Wildcards and {a|b} choices, from the seed
  let expanded: { prompt: string; negativePrompt: string } | null = null;
  if (hasRandomParts(activePrompt) || hasRandomParts(activeNegative)) {
    const rng = seededRandom(random?.seed ?? 0);
    try {
      expanded = {
        prompt: expandRandom(activePrompt, rng, random?.wildcards ?? null),
        negativePrompt: expandRandom(activeNegative, rng, random?.wildcards ?? null),
      };
    } catch (e) {
      if (e instanceof WildcardError) throw new WorkflowError(e.message);
      throw e;
    }
  }
  const positive = parsePrompt(expanded?.prompt ?? activePrompt);
  const negative = parsePrompt(expanded?.negativePrompt ?? activeNegative);
  const issues = [...positive.issues, ...negative.issues];
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length > 0) throw new WorkflowError(errors.map((e) => e.message).join("\n"));
  const warnings = issues.map((i) => i.message);
  if (negative.loras.length > 0) warnings.push("LoRA tags in the negative prompt are ignored");
  return { positive, negative, warnings, expanded };
}

export function applyStyles(styles: PromptStyle[], prompt: string, negativePrompt: string) {
  let positive = prompt;
  let negative = negativePrompt;
  for (const style of styles) {
    positive = applyStyle(style.prompt, positive);
    negative = applyStyle(style.negativePrompt, negative);
  }
  return { prompt: positive, negativePrompt: negative };
}

/** Addons that need an image */
export function addonImage(addon: Addon) {
  return addon.type === "controlNet" ? addon.controlNet.image : addon.type === "ipAdapter" ? addon.ipAdapter.image : null;
}
const IMAGE_SCALE_METHOD = "lanczos";

/** Sizes passed to the latent space must be multiples of 8 */
const roundTo8 = (n: number) => Math.max(8, Math.round(n / 8) * 8);

/**
 * Turns the generation parameters into a ComfyUI graph (API format).
 *
 * The data between steps is either a latent or an image; each step converts it
 * to what it needs with VAEDecode / VAEEncode, so steps can come in any order.
 */
export function buildWorkflow(request: WorkflowRequest): BuiltWorkflow {
  const { kind, params, seed } = request;
  const anima = isAnimaWorkflow(params.workflow);
  if (!params.model) throw new WorkflowError(anima ? "Select a diffusion model" : "Select a model");
  if (anima) {
    if (!params.textEncoder) throw new WorkflowError("Select a Text Encoder for Split (FLUX / Anima)");
    if (!params.vae) throw new WorkflowError("Select a VAE for Split (FLUX / Anima)");
  }
  if (kind === "imageToImage" && !request.inputImageName) throw new WorkflowError("Select an input image");

  const g = new GraphBuilder();
  const nodeLabels: Record<string, string> = {};
  const skippedSteps: StepModule["type"][] = [];
  const warnings: string[] = [];

  const requireNode = (node: OptionalNode, feature: string) => {
    if (request.nodes && !request.nodes[node]) {
      throw new WorkflowError(
        `${feature} needs the custom node ${OPTIONAL_NODES[node]}, which this ComfyUI does not have. Run the backend setup again, or install it in your ComfyUI.`,
      );
    }
  };
  const addons = (params.addons ?? []).filter((a) => a.enabled);
  const steps = (params.modules ?? []).filter((m) => m.enabled);
  if (anima) {
    for (const addon of addons) {
      if (!isAddonSupported(addon.type, params.workflow)) {
        throw new WorkflowError(`${ADDON_LABELS[addon.type]} is not supported with Split (FLUX / Anima) models`);
      }
    }
    for (const step of steps) {
      if (!isStepSupported(step.type, params.workflow)) {
        throw new WorkflowError("Refiner checkpoints are not supported with Split (FLUX / Anima) models");
      }
    }
  }

  const {
    positive: positivePrompt,
    negative: negativePrompt,
    warnings: promptWarnings,
    expanded,
  } = preparePrompts(params, { seed: request.seed, wildcards: request.wildcards ?? null });
  warnings.push(...promptWarnings);
  if (request.embeddings) {
    for (const name of [...positivePrompt.embeddings, ...negativePrompt.embeddings]) {
      if (!embeddingExists(name, request.embeddings)) warnings.push(`Embedding not found: ${name}`);
    }
  }

  // Model, CLIP and VAE
  let model: Link;
  let clip: Link;
  let vae: Link;
  if (anima) {
    model = out(
      g.add(
        "UNETLoader",
        { unet_name: params.model, weight_dtype: params.weightDtype || "default" },
        "Diffusion Model",
      ),
      0,
    );
    const clipInputs: Record<string, unknown> = {
      clip_name: params.textEncoder,
      type: params.clipType || "stable_diffusion",
    };
    if (params.clipDevice && params.clipDevice !== "default") clipInputs.device = params.clipDevice;
    clip = out(g.add("CLIPLoader", clipInputs, "Text Encoder"), 0);
    vae = out(g.add("VAELoader", { vae_name: params.vae }, "VAE"), 0);
  } else {
    const checkpoint = g.add("CheckpointLoaderSimple", { ckpt_name: params.model }, "Checkpoint");
    model = out(checkpoint, 0);
    clip = out(checkpoint, 1);
    vae = out(checkpoint, 2);
    if (params.textEncoder) {
      const clipInputs: Record<string, unknown> = {
        clip_name: params.textEncoder,
        type: params.clipType || "stable_diffusion",
      };
      if (params.clipDevice && params.clipDevice !== "default") clipInputs.device = params.clipDevice;
      clip = out(g.add("CLIPLoader", clipInputs, "Text Encoder"), 0);
    }
    if (params.vae) vae = out(g.add("VAELoader", { vae_name: params.vae }, "VAE"));
  }

  for (const lora of positivePrompt.loras) {
    let file = lora.name;
    if (request.loras) {
      const resolved = resolveModelName(lora.name, request.loras);
      if ("error" in resolved) throw new WorkflowError(resolved.error);
      file = resolved.file;
    }
    if (anima) {
      const loader = g.add(
        "LoraLoaderModelOnly",
        { model, lora_name: file, strength_model: lora.modelStrength },
        `LoRA ${lora.name}`,
      );
      model = out(loader, 0);
    } else {
      const loader = g.add(
        "LoraLoader",
        { model, clip, lora_name: file, strength_model: lora.modelStrength, strength_clip: lora.clipStrength },
        `LoRA ${lora.name}`,
      );
      model = out(loader, 0);
      clip = out(loader, 1);
    }
  }

  if (!anima && params.clipSkip > 1) {
    clip = out(g.add("CLIPSetLastLayer", { clip, stop_at_clip_layer: -params.clipSkip }, "CLIP Skip"));
  }

  const basePositive = out(g.add("CLIPTextEncode", { text: positivePrompt.text, clip }, "Prompt"));
  const baseNegative = out(g.add("CLIPTextEncode", { text: negativePrompt.text, clip }, "Negative Prompt"));
  let positive = basePositive;
  let negative = baseNegative;

  const addonImageNode = (addon: Addon, label: string): Link => {
    const name = request.addonImages?.[addon.id];
    if (!name) throw new WorkflowError(`${label}: select an image`);
    return out(g.add("LoadImage", { image: name }, `${label} Image`));
  };

  // Addons, in the order of the list: model patches and conditioning
  let layerDiffuse: Addon["layerDiffuse"] | null = null;
  for (const addon of addons) {
    const label = ADDON_LABELS[addon.type];
    switch (addon.type) {
      case "freeU": {
        const { b1, b2, s1, s2 } = addon.freeU;
        model = out(g.add("FreeU_V2", { model, b1, b2, s1, s2 }, label));
        break;
      }
      case "kohyaDeepShrink": {
        const s = addon.kohyaDeepShrink;
        model = out(
          g.add(
            "PatchModelAddDownscale",
            {
              model,
              block_number: s.blockNumber,
              downscale_factor: s.downscaleFactor,
              start_percent: s.startPercent,
              end_percent: s.endPercent,
              downscale_after_skip: s.downscaleAfterSkip,
              downscale_method: s.downscaleMethod,
              upscale_method: s.upscaleMethod,
            },
            label,
          ),
        );
        break;
      }
      case "rescaleCfg":
        model = out(g.add("RescaleCFG", { model, multiplier: addon.rescaleCfg.multiplier }, label));
        break;
      case "cfgZeroStar":
        model = out(g.add("CFGZeroStar", { model }, label));
        break;
      case "flowShift":
        model = out(g.add("ModelSamplingAuraFlow", { model, shift: addon.flowShift.shift }, label));
        break;
      case "pag":
        model = out(g.add("PerturbedAttentionGuidance", { model, scale: addon.pag.scale }, label));
        break;
      case "sag":
        model = out(
          g.add("SelfAttentionGuidance", { model, scale: addon.sag.scale, blur_sigma: addon.sag.blurSigma }, label),
        );
        break;
      case "ipAdapter": {
        requireNode("IPAdapterAdvanced", label);
        const s = addon.ipAdapter;
        const loader = g.add("IPAdapterUnifiedLoader", { model, preset: s.preset }, `${label} Loader`);
        model = out(
          g.add(
            "IPAdapterAdvanced",
            {
              model: out(loader, 0),
              ipadapter: out(loader, 1),
              image: addonImageNode(addon, label),
              weight: s.weight,
              weight_type: s.weightType,
              combine_embeds: "concat",
              start_at: s.start,
              end_at: s.end,
              embeds_scaling: "V only",
            },
            label,
          ),
        );
        break;
      }
      case "controlNet": {
        const s = addon.controlNet;
        if (!s.model) throw new WorkflowError(`${label}: select a ControlNet model`);
        let hint = addonImageNode(addon, label);
        if (s.preprocessor === CANNY_PREPROCESSOR) {
          hint = out(g.add("Canny", { image: hint, low_threshold: 0.4, high_threshold: 0.8 }, `${label} Canny`));
        } else if (s.preprocessor && s.preprocessor !== "none") {
          requireNode("AIO_Preprocessor", `${label} preprocessor`);
          const id = g.add(
            "AIO_Preprocessor",
            { image: hint, preprocessor: s.preprocessor, resolution: s.resolution },
            `${label} Preprocessor`,
          );
          nodeLabels[id] = `${label} Preprocessor`;
          hint = out(id);
        }
        const loader = g.add("ControlNetLoader", { control_net_name: s.model });
        const applied = g.add(
          "ControlNetApplyAdvanced",
          {
            positive,
            negative,
            control_net: out(loader),
            image: hint,
            strength: s.strength,
            start_percent: s.start,
            end_percent: s.end,
            vae,
          },
          label,
        );
        positive = out(applied, 0);
        negative = out(applied, 1);
        break;
      }
      case "layerDiffuse":
        requireNode("LayeredDiffusionApply", label);
        layerDiffuse = addon.layerDiffuse;
        break;
    }
  }
  // Applied last, so it patches the model the other addons produced
  if (layerDiffuse) {
    model = out(
      g.add("LayeredDiffusionApply", { model, config: layerDiffuse.config, weight: layerDiffuse.weight }, "Layer Diffuse"),
    );
  }

  // Current data: a latent or an image, and its size
  let state: { type: "latent" | "image"; link: Link } ;
  let width = roundTo8(params.width);
  let height = roundTo8(params.height);

  const toLatent = (): Link => {
    if (state.type === "image") state = { type: "latent", link: out(g.add("VAEEncode", { pixels: state.link, vae })) };
    return state.link;
  };
  const toImage = (): Link => {
    if (state.type === "latent") state = { type: "image", link: out(g.add("VAEDecode", { samples: state.link, vae })) };
    return state.link;
  };

  const sampler = (latent: Link, samplerSeed: number, steps: number, denoise: number, label: string) => {
    const id = g.add(
      "KSampler",
      {
        model,
        seed: samplerSeed,
        steps,
        cfg: params.cfg,
        sampler_name: params.sampler,
        scheduler: params.scheduler,
        positive,
        negative,
        latent_image: latent,
        denoise,
      },
      label,
    );
    nodeLabels[id] = label;
    return out(id);
  };

  const upscaleWithModel = (modelName: string, targetWidth: number, targetHeight: number, label: string) => {
    if (!modelName) throw new WorkflowError(`${label}: select an upscale model`);
    const loader = g.add("UpscaleModelLoader", { model_name: modelName });
    const upscaled = g.add("ImageUpscaleWithModel", { upscale_model: out(loader), image: toImage() }, label);
    nodeLabels[upscaled] = label;
    // The model scales by its own factor (often 4x): resize to the requested size
    const resized = g.add("ImageScale", {
      image: out(upscaled),
      upscale_method: IMAGE_SCALE_METHOD,
      width: targetWidth,
      height: targetHeight,
      crop: "disabled",
    });
    state = { type: "image", link: out(resized) };
  };

  // Starting latent
  if (kind === "textToImage") {
    state = {
      type: "latent",
      link: out(g.add("EmptyLatentImage", { width, height, batch_size: params.batchSize })),
    };
  } else {
    const loaded = g.add("LoadImage", { image: request.inputImageName }, "Input Image");
    const scaled = g.add("ImageScale", {
      image: out(loaded),
      upscale_method: IMAGE_SCALE_METHOD,
      width,
      height,
      crop: "center",
    });
    state = { type: "image", link: out(scaled) };
    toLatent();
    if (params.batchSize > 1) {
      state = {
        type: "latent",
        link: out(g.add("RepeatLatentBatch", { samples: state.link, amount: params.batchSize })),
      };
    }
  }

  // The refiner: its own checkpoint and prompts (no LoRAs or addons)
  const refinerParts = (name: string) => {
    if (!name) throw new WorkflowError("Refiner: select a model");
    const loader = g.add("CheckpointLoaderSimple", { ckpt_name: name }, "Refiner Checkpoint");
    let refinerClip = out(loader, 1);
    if (params.clipSkip > 1) {
      refinerClip = out(g.add("CLIPSetLastLayer", { clip: refinerClip, stop_at_clip_layer: -params.clipSkip }));
    }
    return {
      model: out(loader, 0),
      positive: out(g.add("CLIPTextEncode", { text: positivePrompt.text, clip: refinerClip }, "Refiner Prompt")),
      negative: out(g.add("CLIPTextEncode", { text: negativePrompt.text, clip: refinerClip }, "Refiner Negative Prompt")),
    };
  };
  const advancedSampler = (
    inputs: { model: Link; positive: Link; negative: Link; latent: Link },
    total: number,
    start: number,
    end: number,
    first: boolean,
    label: string,
  ) => {
    const id = g.add(
      "KSamplerAdvanced",
      {
        model: inputs.model,
        add_noise: first ? "enable" : "disable",
        noise_seed: seed,
        steps: total,
        cfg: params.cfg,
        sampler_name: params.sampler,
        scheduler: params.scheduler,
        positive: inputs.positive,
        negative: inputs.negative,
        latent_image: inputs.latent,
        start_at_step: start,
        end_at_step: end,
        return_with_leftover_noise: first ? "enable" : "disable",
      },
      label,
    );
    nodeLabels[id] = label;
    return out(id);
  };

  const denoise = kind === "textToImage" ? 1 : params.denoise;
  if (steps[0]?.type === "refiner") {
    // Main model, then the refiner, on one noise schedule (as A1111's refiner switch)
    const s = steps[0].refiner;
    const refiner = refinerParts(s.model);
    // KSampler's denoise d over n steps is the last n of n / d steps
    const total = Math.max(1, Math.round(params.steps / Math.max(denoise, 0.01)));
    const start = total - params.steps;
    const switchStep = Math.min(total - 1, Math.max(start + 1, start + Math.round(params.steps * s.switchAt)));
    const base = advancedSampler({ model, positive, negative, latent: toLatent() }, total, start, switchStep, true, "Sampler");
    state = {
      type: "latent",
      link: advancedSampler({ ...refiner, latent: base }, total, switchStep, 10000, false, "Refiner"),
    };
  } else {
    state = { type: "latent", link: sampler(toLatent(), seed, params.steps, denoise, "Sampler") };
  }

  for (const [index, step] of steps.entries()) {
    switch (step.type) {
      case "refiner": {
        if (index === 0) break; // done with the main sampler
        // After other steps: refine the result, like image to image with the refiner
        const refiner = refinerParts(step.refiner.model);
        const id = g.add(
          "KSampler",
          {
            model: refiner.model,
            seed,
            steps: params.steps,
            cfg: params.cfg,
            sampler_name: params.sampler,
            scheduler: params.scheduler,
            positive: refiner.positive,
            negative: refiner.negative,
            latent_image: toLatent(),
            denoise: Math.max(0.01, 1 - step.refiner.switchAt),
          },
          "Refiner",
        );
        nodeLabels[id] = "Refiner";
        state = { type: "latent", link: out(id) };
        break;
      }
      case "hiresFix": {
        const s = step.hiresFix;
        const targetWidth = roundTo8(width * s.scale);
        const targetHeight = roundTo8(height * s.scale);
        if (s.upscaler === LATENT_UPSCALER) {
          if (anima) {
            warnings.push("HiresFix: Latent upscaling may degrade Split (FLUX / Anima) results; use an upscale model instead");
          }
          state = {
            type: "latent",
            link: out(
              g.add("LatentUpscale", {
                samples: toLatent(),
                upscale_method: s.latentMethod || "bilinear",
                width: targetWidth,
                height: targetHeight,
                crop: "disabled",
              }),
            ),
          };
        } else {
          upscaleWithModel(s.upscaler, targetWidth, targetHeight, "HiresFix Upscale");
        }
        width = targetWidth;
        height = targetHeight;
        state = { type: "latent", link: sampler(toLatent(), seed, s.steps, s.denoise, "HiresFix") };
        break;
      }
      case "upscaler": {
        const s = step.upscaler;
        width = Math.round(width * s.scale);
        height = Math.round(height * s.scale);
        upscaleWithModel(s.model, width, height, "Upscaler");
        break;
      }
      case "faceDetailer": {
        requireNode("FaceDetailer", "FaceDetailer");
        requireNode("UltralyticsDetectorProvider", "FaceDetailer");
        const s = step.faceDetailer;
        if (!s.detector) throw new WorkflowError("FaceDetailer: select a detection model");
        const detector = g.add("UltralyticsDetectorProvider", { model_name: s.detector }, "Face Detector");
        const sam = s.sam ? out(g.add("SAMLoader", { model_name: s.sam, device_mode: "AUTO" }, "SAM")) : null;
        // The prompt without ControlNet: the faces are sampled at another size and place
        const facePositive = s.prompt.trim()
          ? out(g.add("CLIPTextEncode", { text: parsePrompt(s.prompt).text, clip }, "FaceDetailer Prompt"))
          : basePositive;
        const id = g.add(
          "FaceDetailer",
          {
            image: toImage(),
            model,
            clip,
            vae,
            guide_size: s.guideSize,
            guide_size_for: true,
            max_size: s.maxSize,
            seed,
            steps: s.steps,
            cfg: params.cfg,
            sampler_name: params.sampler,
            scheduler: params.scheduler,
            positive: facePositive,
            negative: baseNegative,
            denoise: s.denoise,
            feather: s.feather,
            noise_mask: true,
            force_inpaint: true,
            bbox_threshold: s.threshold,
            bbox_dilation: s.dilation,
            bbox_crop_factor: s.cropFactor,
            sam_detection_hint: "center-1",
            sam_dilation: 0,
            sam_threshold: 0.93,
            sam_bbox_expansion: 0,
            sam_mask_hint_threshold: 0.7,
            sam_mask_hint_use_negative: "False",
            drop_size: 10,
            bbox_detector: out(detector, 0),
            wildcard: "",
            cycle: s.cycles,
            ...(sam ? { sam_model_opt: sam } : {}),
          },
          "FaceDetailer",
        );
        nodeLabels[id] = "FaceDetailer";
        state = { type: "image", link: out(id, 0) };
        break;
      }
      case "saveIntermediate": {
        const images =
          state.type === "image" ? state.link : out(g.add("VAEDecode", { samples: state.link, vae }));
        g.add("SaveImage", { images, filename_prefix: `${request.filenamePrefix ?? "LatentStudio"}-intermediate` });
        break;
      }
      default:
        skippedSteps.push(step.type);
    }
  }

  if (layerDiffuse && state.type === "image") {
    warnings.push("Layer Diffuse: the background is not transparent when an Upscaler or FaceDetailer step comes last");
  }
  let finalImage: Link;
  if (layerDiffuse && state.type === "latent") {
    // Decodes the transparency from the latent together with the RGB image
    const samples = state.link;
    finalImage = out(
      g.add(
        "LayeredDiffusionDecodeRGBA",
        {
          samples,
          images: toImage(),
          sd_version: layerDiffuse.config.split(",")[0].trim() || "SDXL",
          sub_batch_size: 16,
        },
        "Layer Diffuse Decode",
      ),
    );
  } else {
    finalImage = toImage();
  }

  const save = g.add(
    "SaveImage",
    { images: finalImage, filename_prefix: request.filenamePrefix ?? "LatentStudio" },
    "Output",
  );

  return { prompt: g.build(), outputNodeId: save, nodeLabels, width, height, skippedSteps, warnings, expanded };
}
