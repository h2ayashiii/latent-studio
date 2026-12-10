export type ProjectKind = "textToImage" | "imageToImage";

/** A processing step run after sampling (the "Steps" list) */
export type StepModuleType = "hiresFix" | "upscaler" | "faceDetailer" | "saveIntermediate";

/** An option added to the sampler (the "Addons" list) */
export type AddonType = "freeU" | "controlNet" | "ipAdapter" | "layerDiffuse" | "rescaleCfg";

export interface HiresFixSettings {
  scale: number;
  steps: number;
  denoise: number;
  upscaler: string;
}

export interface UpscalerSettings {
  model: string;
  scale: number;
}

export interface StepModule {
  id: string;
  type: StepModuleType;
  enabled: boolean;
  expanded: boolean;
  hiresFix: HiresFixSettings;
  upscaler: UpscalerSettings;
}

export interface Addon {
  id: string;
  type: AddonType;
  enabled: boolean;
}

export interface InputImage {
  name: string;
  url: string;
  width: number;
  height: number;
}

export interface GenerationParams {
  model: string;
  vae: string;
  clipSkip: number;
  workflow: string;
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
  inputImage: InputImage | null;
}

export interface GeneratedImage {
  id: string;
  url: string;
  width: number;
  height: number;
  seed: number;
  kind: ProjectKind;
  createdAt: number;
  params: GenerationParams;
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
