import type {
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
  { value: "dpmpp_3m_sde", label: "DPM++ 3M SDE" },
  { value: "ddim", label: "DDIM" },
  { value: "uni_pc", label: "UniPC" },
  { value: "lcm", label: "LCM" },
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

export const SAMPLE_VAES: Option[] = [
  { value: "", label: "Default (from model)" },
  { value: "sdxl_vae.safetensors", label: "sdxl_vae" },
  { value: "vae-ft-mse-840000-ema-pruned.safetensors", label: "vae-ft-mse-840000-ema-pruned" },
];

export const SAMPLE_UPSCALERS: Option[] = [
  { value: "latent", label: "Latent (bilinear)" },
  { value: "RealESRGAN_x4plus.pth", label: "RealESRGAN x4plus" },
  { value: "4x-UltraSharp.pth", label: "4x UltraSharp" },
];

export const WORKFLOWS: Option[] = [{ value: "auto", label: "Auto" }];

export interface SizePreset {
  width: number;
  height: number;
  group: string;
}

export const SIZE_PRESETS: SizePreset[] = [
  { width: 1024, height: 1024, group: "SDXL" },
  { width: 896, height: 1152, group: "SDXL" },
  { width: 832, height: 1216, group: "SDXL" },
  { width: 768, height: 1344, group: "SDXL" },
  { width: 1152, height: 896, group: "SDXL" },
  { width: 1216, height: 832, group: "SDXL" },
  { width: 1344, height: 768, group: "SDXL" },
  { width: 512, height: 512, group: "SD 1.5" },
  { width: 512, height: 768, group: "SD 1.5" },
  { width: 768, height: 512, group: "SD 1.5" },
];

export const STEP_MODULE_LABELS: Record<StepModuleType, string> = {
  hiresFix: "HiresFix",
  upscaler: "Upscaler",
  faceDetailer: "FaceDetailer",
  saveIntermediate: "Save Intermediate Image",
};

export const ADDON_LABELS: Record<AddonType, string> = {
  freeU: "FreeU",
  controlNet: "ControlNet",
  ipAdapter: "IPAdapter",
  layerDiffuse: "Layer Diffuse",
  rescaleCfg: "Rescale CFG",
};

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
    hiresFix: { scale: 1.5, steps: 10, denoise: 0.5, upscaler: "latent" },
    upscaler: { model: "RealESRGAN_x4plus.pth", scale: 2 },
  };
}

export function createDefaultParams(kind: ProjectKind): GenerationParams {
  return {
    model: "",
    vae: "",
    clipSkip: 1,
    workflow: "auto",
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
