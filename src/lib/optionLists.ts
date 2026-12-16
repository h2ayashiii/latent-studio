import {
  ANIMA_CLIP_DEVICES,
  ANIMA_WEIGHT_DTYPES,
  CLIP_TYPES,
  SAMPLERS,
  SCHEDULERS,
  type Option,
} from "../defaults";
import type { ComfyOptions } from "./useComfy";

/** The choices shown in the Config panel: from ComfyUI when connected, empty file lists otherwise */
export interface OptionLists {
  models: Option[];
  diffusionModels: Option[];
  textEncoders: Option[];
  animaTextEncoders: Option[];
  clipTypes: Option[];
  weightDtypes: Option[];
  clipDevices: Option[];
  vaes: Option[];
  animaVaes: Option[];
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

// Built-in node choices shown before connecting; file lists stay empty until ComfyUI responds
const OFFLINE_EXTRAS = {
  controlNets: [] as Option[],
  preprocessors: [NONE_PREPROCESSOR, CANNY_OPTION],
  ipAdapterPresets: plain(["PLUS (high strength)", "STANDARD (medium strength)", "PLUS FACE (portraits)"]),
  ipAdapterWeightTypes: plain(["linear", "style transfer", "composition"]),
  detectors: [] as Option[],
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

export function sortOptionsAsc(options: Option[]): Option[] {
  return [...options].sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
}

function algorithmOptions(values: string[], known: Option[]): Option[] {
  return sortOptionsAsc(values.map((value) => ({ value, label: formatAlgorithmLabel(value, known) })));
}

function labeledOptions(values: string[], known: Option[]): Option[] {
  if (values.length === 0) return known;
  const labels = new Map(known.map((o) => [o.value, o.label]));
  return values.map((value) => ({
    value,
    label: labels.get(value) ?? value,
  }));
}

const files = (values: string[]): Option[] => values.map((value) => ({ value, label: stripExtension(value) }));

const DEFAULT_FROM_MODEL: Option = { value: "", label: "Default (from model)" };
const LATENT_OPTION: Option = { value: "latent", label: "Latent" };

export function getOptionLists(options: ComfyOptions | null): OptionLists {
  if (!options) {
    return {
      models: [],
      diffusionModels: [],
      textEncoders: [DEFAULT_FROM_MODEL],
      animaTextEncoders: [],
      clipTypes: CLIP_TYPES,
      weightDtypes: ANIMA_WEIGHT_DTYPES,
      clipDevices: ANIMA_CLIP_DEVICES,
      vaes: [DEFAULT_FROM_MODEL],
      animaVaes: [],
      hiresUpscalers: [LATENT_OPTION],
      upscaleModels: [],
      samplers: sortOptionsAsc(SAMPLERS),
      schedulers: sortOptionsAsc(SCHEDULERS),
      ...OFFLINE_EXTRAS,
      nodes: null,
    };
  }
  const upscaleModels = files(options.upscaleModels);
  const textEncoderFiles = files(options.textEncoders);
  const vaeFiles = files(options.vaes);
  return {
    models: files(options.checkpoints),
    diffusionModels: files(options.diffusionModels),
    textEncoders: [DEFAULT_FROM_MODEL, ...textEncoderFiles],
    animaTextEncoders: textEncoderFiles,
    clipTypes: labeledOptions(options.clipTypes, CLIP_TYPES),
    weightDtypes: labeledOptions(options.weightDtypes, ANIMA_WEIGHT_DTYPES),
    clipDevices: labeledOptions(options.clipDevices, ANIMA_CLIP_DEVICES),
    vaes: [DEFAULT_FROM_MODEL, ...vaeFiles],
    animaVaes: vaeFiles,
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

/** Combines all-in-one checkpoints and split diffusion models into one grouped dropdown list */
export function combinedModelOptions(lists: OptionLists): Option[] {
  return [
    ...lists.models.map((o) => ({ ...o, value: `checkpoints:${o.value}`, group: "All-in-One (SD15 / SDXL)" })),
    ...lists.diffusionModels.map((o) => ({
      ...o,
      value: `diffusion_models:${o.value}`,
      group: "Split (FLUX / Anima)",
    })),
  ];
}

/** Keeps a value that is not in the list visible instead of showing an empty select */
export function ensureOption(list: Option[], value: string): Option[] {
  if (!value || list.some((o) => o.value === value)) return list;
  const raw = value.replace(/^(checkpoints|diffusion_models):/, "");
  return [...list, { value, label: `${stripExtension(raw)} (not found)` }];
}
