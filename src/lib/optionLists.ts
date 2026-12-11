import {
  SAMPLE_MODELS,
  SAMPLE_UPSCALERS,
  SAMPLE_VAES,
  SAMPLERS,
  SCHEDULERS,
  type Option,
} from "../defaults";
import type { ComfyOptions } from "./useComfy";

/** The choices shown in the Config panel: from ComfyUI when connected, sample values otherwise */
export interface OptionLists {
  models: Option[];
  vaes: Option[];
  /** For HiresFix: latent upscaling plus the upscale models */
  hiresUpscalers: Option[];
  upscaleModels: Option[];
  samplers: Option[];
  schedulers: Option[];
  controlNets: Option[];
  preprocessors: Option[];
  ipAdapterPresets: Option[];
  ipAdapterWeightTypes: Option[];
  detectors: Option[];
  /** With "None" first */
  sams: Option[];
  layerDiffuseConfigs: Option[];
  /** Custom nodes ComfyUI has; null when not connected */
  nodes: ComfyOptions["nodes"] | null;
}

const plain = (values: string[]): Option[] => values.map((value) => ({ value, label: value }));

const NONE_PREPROCESSOR: Option = { value: "none", label: "None (the image is already a hint)" };
const CANNY_OPTION: Option = { value: "canny", label: "Canny (ComfyUI built-in)" };

// Shown before connecting; the real lists come from ComfyUI
const SAMPLE_EXTRAS = {
  controlNets: [] as Option[],
  preprocessors: [NONE_PREPROCESSOR, CANNY_OPTION],
  ipAdapterPresets: plain(["PLUS (high strength)", "STANDARD (medium strength)", "PLUS FACE (portraits)"]),
  ipAdapterWeightTypes: plain(["linear", "style transfer", "composition"]),
  detectors: plain(["bbox/face_yolov8m.pt"]),
  sams: [{ value: "", label: "None" }],
  layerDiffuseConfigs: plain(["SDXL, Conv Injection", "SDXL, Attention Injection", "SD15, Attention Injection"]),
};

const stripExtension = (name: string) => name.replace(/\.(safetensors|ckpt|pt|pth|bin|sft|gguf)$/i, "");

function withLabels(values: string[], known: Option[]): Option[] {
  const labels = new Map(known.map((o) => [o.value, o.label]));
  return values.map((value) => ({ value, label: labels.get(value) ?? value }));
}

const files = (values: string[]): Option[] => values.map((value) => ({ value, label: stripExtension(value) }));

const LATENT_OPTION: Option = { value: "latent", label: "Latent (bilinear)" };

export function getOptionLists(options: ComfyOptions | null): OptionLists {
  if (!options) {
    return {
      models: SAMPLE_MODELS,
      vaes: SAMPLE_VAES,
      hiresUpscalers: SAMPLE_UPSCALERS,
      upscaleModels: SAMPLE_UPSCALERS.filter((u) => u.value !== "latent"),
      samplers: SAMPLERS,
      schedulers: SCHEDULERS,
      ...SAMPLE_EXTRAS,
      nodes: null,
    };
  }
  const upscaleModels = files(options.upscaleModels);
  return {
    models: files(options.checkpoints),
    vaes: [{ value: "", label: "Default (from model)" }, ...files(options.vaes)],
    hiresUpscalers: [LATENT_OPTION, ...upscaleModels],
    upscaleModels,
    samplers: withLabels(options.samplers, SAMPLERS),
    schedulers: withLabels(options.schedulers, SCHEDULERS),
    controlNets: files(options.controlNets),
    preprocessors: [
      NONE_PREPROCESSOR,
      CANNY_OPTION,
      ...plain(options.preprocessors.filter((p) => p !== "none")),
    ],
    ipAdapterPresets: plain(options.ipAdapterPresets),
    ipAdapterWeightTypes: plain(options.ipAdapterWeightTypes),
    detectors: files(options.detectors),
    sams: [{ value: "", label: "None" }, ...files(options.sams)],
    layerDiffuseConfigs: plain(options.layerDiffuseConfigs),
    nodes: options.nodes,
  };
}

/** Keeps a value that is not in the list visible instead of showing an empty select */
export function ensureOption(list: Option[], value: string): Option[] {
  if (!value || list.some((o) => o.value === value)) return list;
  return [...list, { value, label: `${stripExtension(value)} (not found)` }];
}
