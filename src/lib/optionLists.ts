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
}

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
  };
}

/** Keeps a value that is not in the list visible instead of showing an empty select */
export function ensureOption(list: Option[], value: string): Option[] {
  if (!value || list.some((o) => o.value === value)) return list;
  return [...list, { value, label: `${stripExtension(value)} (not found)` }];
}
