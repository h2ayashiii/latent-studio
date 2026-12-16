import type {
  Addon,
  AddonType,
  GenerationParams,
  Project,
  ProjectKind,
  StepModule,
  StepModuleType,
} from "./types";

export interface Option {
  value: string;
  label: string;
  group?: string;
}

// Sampler and scheduler names as ComfyUI's KSampler node accepts them
export const SAMPLERS: Option[] = [
  { value: "euler", label: "Euler" },
  { value: "euler_ancestral", label: "Euler Ancestral" },
  { value: "heun", label: "Heun" },
  { value: "dpm_2", label: "DPM 2" },
  { value: "dpm_2_ancestral", label: "DPM 2 Ancestral" },
  { value: "lms", label: "LMS" },
  { value: "dpmpp_2m", label: "DPM++ 2M" },
  { value: "dpmpp_sde", label: "DPM++ SDE" },
  { value: "dpmpp_2m_sde", label: "DPM++ 2M SDE" },
  { value: "dpmpp_2m_sde_gpu", label: "DPM++ 2M SDE GPU" },
  { value: "dpmpp_3m_sde", label: "DPM++ 3M SDE" },
  { value: "ddim", label: "DDIM" },
  { value: "uni_pc", label: "UniPC" },
  { value: "lcm", label: "LCM" },
  { value: "er_sde", label: "ER SDE" },
];

export const SCHEDULERS: Option[] = [
  { value: "normal", label: "Normal" },
  { value: "karras", label: "Karras" },
  { value: "exponential", label: "Exponential" },
  { value: "sgm_uniform", label: "SGM Uniform" },
  { value: "simple", label: "Simple" },
  { value: "ddim_uniform", label: "DDIM Uniform" },
  { value: "beta", label: "Beta" },
];

// Sample entries until the model folder is scanned
export const SAMPLE_MODELS: Option[] = [
  { value: "SDXL/sd_xl_base_1.0.safetensors", label: "SDXL/sd_xl_base_1.0" },
  { value: "SDXL/illustrious_v1.safetensors", label: "SDXL/illustrious_v1" },
  { value: "SD15/v1-5-pruned-emaonly.safetensors", label: "SD15/v1-5-pruned-emaonly" },
];

export const SAMPLE_DIFFUSION_MODELS: Option[] = [
  { value: "Anima/anima-preview2.safetensors", label: "Anima/anima-preview2" },
  { value: "Anima/anima-preview.safetensors", label: "Anima/anima-preview" },
];

export const SAMPLE_TEXT_ENCODERS: Option[] = [
  { value: "qwen_3_06b_base.safetensors", label: "qwen_3_06b_base" },
];

export const SAMPLE_VAES: Option[] = [
  { value: "", label: "Default (from model)" },
  { value: "sdxl_vae.safetensors", label: "sdxl_vae" },
  { value: "vae-ft-mse-840000-ema-pruned.safetensors", label: "vae-ft-mse-840000-ema-pruned" },
  { value: "qwen_image_vae.safetensors", label: "qwen_image_vae" },
];

export const ANIMA_WEIGHT_DTYPES: Option[] = [
  { value: "default", label: "Default" },
  { value: "fp8_e4m3fn", label: "FP8 (e4m3fn)" },
  { value: "fp8_e4m3fn_fast", label: "FP8 Fast (e4m3fn)" },
  { value: "fp8_e5m2", label: "FP8 (e5m2)" },
];

export const ANIMA_CLIP_DEVICES: Option[] = [
  { value: "default", label: "Default (GPU)" },
  { value: "cpu", label: "CPU" },
];

export const CLIP_TYPES: Option[] = [
  { value: "stable_diffusion", label: "Stable Diffusion / Anima" },
  { value: "krea2", label: "Krea 2" },
  { value: "moss_image", label: "MOSS-Image" },
  { value: "qwen_image", label: "Qwen Image" },
  { value: "lumina2", label: "Lumina 2" },
  { value: "chroma", label: "Chroma" },
  { value: "flux2", label: "FLUX.2" },
  { value: "omnigen2", label: "OmniGen 2" },
  { value: "hunyuan_image", label: "Hunyuan Image" },
  { value: "hidream", label: "HiDream" },
  { value: "sd3", label: "SD3" },
];

/** Infers CLIPLoader `type` from model / text encoder filenames for Anima, Krea 2, MOSS-Image, etc. */
export function inferClipType(model: string, textEncoder = ""): string {
  const hint = `${model} ${textEncoder}`.toLowerCase();
  if (/krea[-_ ]?2|qwen3vl[-_ ]?4b/.test(hint)) return "krea2";
  if (/moss[-_ ]?image|mossimage|qwen3\.5/.test(hint)) return "moss_image";
  if (/qwen[-_ ]?image/.test(hint)) return "qwen_image";
  if (/lumina/.test(hint)) return "lumina2";
  if (/chroma/.test(hint)) return "chroma";
  if (/flux[-_.]?2/.test(hint)) return "flux2";
  if (/omnigen/.test(hint)) return "omnigen2";
  return "stable_diffusion";
}

export const SAMPLE_UPSCALERS: Option[] = [
  { value: "latent", label: "Latent" },
  { value: "RealESRGAN_x4plus.pth", label: "RealESRGAN x4plus" },
  { value: "4x-UltraSharp.pth", label: "4x UltraSharp" },
];

/** LatentUpscale's methods (ComfyUI nodes.py) */
export const LATENT_UPSCALE_METHODS: Option[] = ["nearest-exact", "bilinear", "area", "bicubic", "bislerp"].map((value) => ({
  value,
  label: value,
}));


export interface SizePreset {
  width: number;
  height: number;
  group: string;
}

export const SIZE_PRESETS: SizePreset[] = [
  { width: 1024, height: 1024, group: "SDXL / Anima" },
  { width: 896, height: 1152, group: "SDXL / Anima" },
  { width: 832, height: 1216, group: "SDXL / Anima" },
  { width: 768, height: 1344, group: "SDXL / Anima" },
  { width: 1152, height: 896, group: "SDXL / Anima" },
  { width: 1216, height: 832, group: "SDXL / Anima" },
  { width: 1344, height: 768, group: "SDXL / Anima" },
  { width: 512, height: 512, group: "SD 1.5" },
  { width: 512, height: 768, group: "SD 1.5" },
  { width: 768, height: 512, group: "SD 1.5" },
];

export const STEP_MODULE_LABELS: Record<StepModuleType, string> = {
  refiner: "Refiner",
  hiresFix: "HiresFix",
  upscaler: "Upscaler",
  faceDetailer: "FaceDetailer",
  saveIntermediate: "Save Intermediate Image",
};

export const ADDON_LABELS: Record<AddonType, string> = {
  controlNet: "ControlNet",
  ipAdapter: "IPAdapter",
  freeU: "FreeU",
  kohyaDeepShrink: "Kohya Deep Shrink",
  rescaleCfg: "Rescale CFG",
  cfgZeroStar: "CFGZeroStar",
  flowShift: "Flow Shift",
  pag: "Perturbed Attention Guidance",
  sag: "Self-Attention Guidance",
  layerDiffuse: "Layer Diffuse (transparent background)",
};

/** Addons that can be added more than once */
export const REPEATABLE_ADDONS: AddonType[] = ["controlNet", "ipAdapter"];

export const KIND_LABELS: Record<ProjectKind, string> = {
  textToImage: "Text to Image",
  imageToImage: "Image to Image",
};

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

export function createStepModule(type: StepModuleType): StepModule {
  return {
    id: newId("module"),
    type,
    enabled: false,
    expanded: false,
    hiresFix: { scale: 1.5, steps: 10, denoise: 0.5, upscaler: "latent", latentMethod: "bilinear" },
    upscaler: { model: "RealESRGAN_x4plus.pth", scale: 2 },
    // Impact Pack's defaults, with a lower denoise as usual for faces
    faceDetailer: {
      detector: "bbox/face_yolov8m.pt",
      sam: "",
      guideSize: 512,
      maxSize: 1024,
      steps: 20,
      denoise: 0.4,
      threshold: 0.5,
      dilation: 10,
      cropFactor: 3,
      feather: 5,
      cycles: 1,
      prompt: "",
    },
    // A1111's default switch point
    refiner: { model: "", switchAt: 0.8 },
  };
}

/** Defaults are those of the ComfyUI nodes */
export function createAddon(type: AddonType): Addon {
  return {
    id: newId("addon"),
    type,
    enabled: true,
    expanded: true,
    freeU: { b1: 1.3, b2: 1.4, s1: 0.9, s2: 0.2 },
    kohyaDeepShrink: {
      blockNumber: 3,
      downscaleFactor: 2,
      startPercent: 0,
      endPercent: 0.35,
      downscaleAfterSkip: true,
      downscaleMethod: "bicubic",
      upscaleMethod: "bicubic",
    },
    rescaleCfg: { multiplier: 0.7 },
    flowShift: { shift: 1.73 },
    pag: { scale: 3 },
    sag: { scale: 0.5, blurSigma: 2 },
    controlNet: { model: "", image: null, preprocessor: "none", resolution: 512, strength: 1, start: 0, end: 1 },
    ipAdapter: { preset: "PLUS (high strength)", image: null, weight: 1, weightType: "linear", start: 0, end: 1 },
    layerDiffuse: { config: "SDXL, Conv Injection", weight: 1 },
  };
}

/** Fills settings missing from an older saved addon or step (e.g. an image's metadata) */
export function normalizeAddon(saved: Partial<Addon> & { type: AddonType }): Addon {
  const base = createAddon(saved.type);
  const merged = { ...base, ...saved } as Addon;
  for (const key of [
    "freeU",
    "kohyaDeepShrink",
    "rescaleCfg",
    "flowShift",
    "pag",
    "sag",
    "controlNet",
    "ipAdapter",
    "layerDiffuse",
  ] as const) {
    merged[key] = { ...base[key], ...(saved[key] ?? {}) } as never;
  }
  return merged;
}

export function normalizeStepModule(saved: Partial<StepModule> & { type: StepModuleType }): StepModule {
  const base = createStepModule(saved.type);
  return {
    ...base,
    ...saved,
    hiresFix: { ...base.hiresFix, ...saved.hiresFix },
    upscaler: { ...base.upscaler, ...saved.upscaler },
    faceDetailer: { ...base.faceDetailer, ...saved.faceDetailer },
    refiner: { ...base.refiner, ...saved.refiner },
  };
}

export function createDefaultParams(kind: ProjectKind): GenerationParams {
  return {
    model: "",
    vae: "",
    clipSkip: 1,
    workflow: "auto",
    textEncoder: "",
    clipType: "stable_diffusion",
    weightDtype: "default",
    clipDevice: "default",
    sampler: "euler_ancestral",
    scheduler: "normal",
    steps: 20,
    cfg: 5,
    width: 1024,
    height: 1024,
    denoise: kind === "imageToImage" ? 0.7 : 1,
    seed: randomSeed(),
    randomizeSeed: true,
    batchSize: 1,
    batches: 1,
    prompt: "",
    negativePrompt: "",
    addons: [],
    modules: [createStepModule("hiresFix"), createStepModule("upscaler")],
    styles: [],
    inputImage: null,
  };
}

export function createProject(kind: ProjectKind, index: number): Project {
  return {
    id: newId("project"),
    name: index <= 1 ? "New Project" : `New Project ${index}`,
    kind,
    params: createDefaultParams(kind),
    outputs: [],
    selectedOutputId: null,
  };
}
