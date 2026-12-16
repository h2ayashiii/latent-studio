export type ProjectKind = "textToImage" | "imageToImage";

/** A processing step run after sampling (the "Steps" list) */
export type StepModuleType = "refiner" | "hiresFix" | "upscaler" | "faceDetailer" | "saveIntermediate";

/** An option added to the sampler (the "Addons" list) */
export type AddonType =
  | "freeU"
  | "kohyaDeepShrink"
  | "controlNet"
  | "ipAdapter"
  | "layerDiffuse"
  | "rescaleCfg"
  | "cfgZeroStar"
  | "flowShift"
  | "pag"
  | "sag";

export interface HiresFixSettings {
  scale: number;
  steps: number;
  denoise: number;
  upscaler: string;
  /** LatentUpscale's upscale_method, used when upscaler is "latent" */
  latentMethod: LatentUpscaleMethod;
}

export type LatentUpscaleMethod = "nearest-exact" | "bilinear" | "area" | "bicubic" | "bislerp";

export interface UpscalerSettings {
  model: string;
  scale: number;
}

/** FaceDetailer (ComfyUI-Impact-Pack): finds faces and samples them again at a larger size */
export interface FaceDetailerSettings {
  /** UltralyticsDetectorProvider model, e.g. bbox/face_yolov8m.pt */
  detector: string;
  /** SAM model for a finer mask; empty: none */
  sam: string;
  guideSize: number;
  maxSize: number;
  steps: number;
  denoise: number;
  /** Detection confidence */
  threshold: number;
  /** Pixels added around each detected box */
  dilation: number;
  /** Context around the face that is sampled with it */
  cropFactor: number;
  feather: number;
  cycles: number;
  /** Prompt for the faces; empty: the main prompt */
  prompt: string;
}

export interface StepModule {
  id: string;
  type: StepModuleType;
  enabled: boolean;
  expanded: boolean;
  hiresFix: HiresFixSettings;
  upscaler: UpscalerSettings;
  faceDetailer: FaceDetailerSettings;
  refiner: RefinerSettings;
}

export interface RefinerSettings {
  /** Checkpoint used for the last part of the steps (e.g. the SDXL refiner) */
  model: string;
  /** Fraction of the steps done by the main model before the refiner takes over */
  switchAt: number;
}

export interface FreeUSettings {
  b1: number;
  b2: number;
  s1: number;
  s2: number;
}

/** ControlNet: an image (optionally preprocessed) that guides the composition */
export interface ControlNetSettings {
  model: string;
  image: InputImage | null;
  /** comfyui_controlnet_aux's AIO_Preprocessor name, "none", or "canny" (ComfyUI's own node) */
  preprocessor: string;
  resolution: number;
  strength: number;
  start: number;
  end: number;
}

/** IPAdapter (ComfyUI_IPAdapter_plus): an image used like a prompt */
export interface IpAdapterSettings {
  preset: string;
  image: InputImage | null;
  weight: number;
  weightType: string;
  start: number;
  end: number;
}

/** LayerDiffuse (ComfyUI-layerdiffuse): a transparent background */
export interface LayerDiffuseSettings {
  config: string;
  weight: number;
}

/** Kohya Deep Shrink (PatchModelAddDownscale): shrinks intermediate UNet blocks at high resolution */
export interface KohyaDeepShrinkSettings {
  blockNumber: number;
  downscaleFactor: number;
  startPercent: number;
  endPercent: number;
  downscaleAfterSkip: boolean;
  downscaleMethod: LatentUpscaleMethod;
  upscaleMethod: LatentUpscaleMethod;
}

export interface Addon {
  id: string;
  type: AddonType;
  enabled: boolean;
  expanded: boolean;
  freeU: FreeUSettings;
  kohyaDeepShrink: KohyaDeepShrinkSettings;
  rescaleCfg: { multiplier: number };
  flowShift: { shift: number };
  pag: { scale: number };
  sag: { scale: number; blurSigma: number };
  controlNet: ControlNetSettings;
  ipAdapter: IpAdapterSettings;
  layerDiffuse: LayerDiffuseSettings;
}

/** A prompt template: `{prompt}` is replaced by the prompt, otherwise the text is appended */
export interface PromptStyle {
  name: string;
  prompt: string;
  negativePrompt: string;
}

export interface InputImage {
  name: string;
  url: string;
  width: number;
  height: number;
  /** Set when the image is in the output folder (sent from the gallery): relative path */
  outputPath?: string;
}

export interface GenerationParams {
  model: string;
  vae: string;
  clipSkip: number;
  workflow: string;
  textEncoder: string;
  clipType: string;
  weightDtype: string;
  clipDevice: string;
  sampler: string;
  scheduler: string;
  steps: number;
  cfg: number;
  width: number;
  height: number;
  /** Only used for image to image */
  denoise: number;
  seed: number;
  randomizeSeed: boolean;
  batchSize: number;
  batches: number;
  prompt: string;
  negativePrompt: string;
  addons: Addon[];
  modules: StepModule[];
  /** Styles applied to the prompts (copies, so an image's metadata holds them) */
  styles: PromptStyle[];
  inputImage: InputImage | null;
}

export interface GeneratedImage {
  id: string;
  url: string;
  width: number;
  height: number;
  /** Seed of the batch the image came from */
  seed: number;
  /** Position in the batch (images of one batch share the seed) */
  batchIndex: number;
  kind: ProjectKind;
  createdAt: number;
  params: GenerationParams;
  /** File in ComfyUI's output folder, when generated by ComfyUI */
  source?: { filename: string; subfolder: string };
  /** Path in the output folder once the image is in the gallery */
  galleryPath?: string;
  /** The prompts as sent, when wildcards or choices changed them */
  expanded?: { prompt: string; negativePrompt: string } | null;
}

export interface Project {
  id: string;
  name: string;
  kind: ProjectKind;
  params: GenerationParams;
  /** Images of the last generation run */
  outputs: GeneratedImage[];
  selectedOutputId: string | null;
}

export interface GenerationProgress {
  projectId: string;
  current: number;
  total: number;
  label: string;
}
