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

const TOKEN_LABELS: Record<string, string> = {
  dpmpp: "DPM++",
  dpm: "DPM",
  sde: "SDE",
  gpu: "GPU",
  cfg: "CFG",
  pp: "++",
  lms: "LMS",
  ddim: "DDIM",
  ddpm: "DDPM",
  lcm: "LCM",
  sgm: "SGM",
  uni: "Uni",
  pc: "PC",
  bh2: "BH2",
  ipndm: "iPNDM",
  deis: "DEIS",
  res: "RES",
  er: "ER",
  kl: "KL",
  ays: "AYS",
  heunpp2: "Heun++ 2",
};

/** Formats ComfyUI sampler/scheduler identifiers into unified space-separated labels */
export function formatAlgorithmLabel(value: string, known: Option[] = []): string {
  const exact = known.find((o) => o.value === value);
  if (exact) return exact.label;
  const tokens = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((raw) => {
      const lower = raw.toLowerCase();
      if (TOKEN_LABELS[lower]) return TOKEN_LABELS[lower];
      if (/^\d+[a-z]+$/.test(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    });
  return tokens.join(" ").replace(/\bCFG \+\+/g, "CFG++").replace(/\bUni PC\b/g, "UniPC");
}

export function sortOptionsDesc(options: Option[]): Option[] {
  return [...options].sort((a, b) => b.label.localeCompare(a.label, "en", { sensitivity: "base" }));
}

function algorithmOptions(values: string[], known: Option[]): Option[] {
  return sortOptionsDesc(values.map((value) => ({ value, label: formatAlgorithmLabel(value, known) })));
}

const files = (values: string[]): Option[] => values.map((value) => ({ value, label: stripExtension(value) }));

const LATENT_OPTION: Option = { value: "latent", label: "Latent" };

export function getOptionLists(options: ComfyOptions | null): OptionLists {
  if (!options) {
    return {
      models: SAMPLE_MODELS,
      vaes: SAMPLE_VAES,
      hiresUpscalers: SAMPLE_UPSCALERS,
      upscaleModels: SAMPLE_UPSCALERS.filter((u) => u.value !== "latent"),
      samplers: sortOptionsDesc(SAMPLERS),
      schedulers: sortOptionsDesc(SCHEDULERS),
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
    samplers: algorithmOptions(options.samplers, SAMPLERS),
    schedulers: algorithmOptions(options.schedulers, SCHEDULERS),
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
