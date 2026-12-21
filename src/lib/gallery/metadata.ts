import {
  ADDON_LABELS,
  createDefaultParams,
  inferClipType,
  normalizeAddon,
  normalizeStepModule,
  SAMPLERS,
  SCHEDULERS,
  STEP_MODULE_LABELS,
} from "../../defaults";
import type { Addon, GenerationParams, InputImage, PromptStyle, ProjectKind, StepModule } from "../../types";
import { isAnimaWorkflow } from "../comfy/workflow";

/** The PNG text chunk this app adds to every image it generates (ComfyUI's extra_pnginfo) */
export const METADATA_KEY = "latent-studio";
const METADATA_VERSION = 1;

/** What is written into the PNG: the parameters without the input image's data */
function imageWithoutData(image: InputImage | null) {
  return image
    ? {
        name: image.name,
        width: image.width,
        height: image.height,
        ...(image.outputPath ? { outputPath: image.outputPath } : {}),
      }
    : null;
}

export function metadataFor(
  kind: ProjectKind,
  params: GenerationParams,
  /** The prompts as sent, when wildcards or choices changed them */
  expanded: { prompt: string; negativePrompt: string } | null = null,
): Record<string, unknown> {
  const addons = params.addons.map((a) => ({
    ...a,
    controlNet: { ...a.controlNet, image: imageWithoutData(a.controlNet.image) },
    ipAdapter: { ...a.ipAdapter, image: imageWithoutData(a.ipAdapter.image) },
  }));
  return {
    version: METADATA_VERSION,
    app: "Latent Studio",
    kind,
    params: { ...params, inputImage: imageWithoutData(params.inputImage), addons },
    ...(expanded ? { expanded } : {}),
  };
}

function isSafeRelativeOutputPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.includes("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    return false;
  }
  return trimmed.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function savedImage(value: unknown): InputImage | null {
  if (!isRecord(value) || typeof value.name !== "string") return null;
  const width = typeof value.width === "number" && Number.isFinite(value.width) ? value.width : 0;
  const height = typeof value.height === "number" && Number.isFinite(value.height) ? value.height : 0;
  const outputPath = isSafeRelativeOutputPath(value.outputPath) ? value.outputPath : undefined;
  return { name: value.name, url: "", width, height, ...(outputPath ? { outputPath } : {}) };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parameters from this app's metadata, filled with defaults for anything missing or malformed */
export function paramsFromMetadata(
  meta: Record<string, unknown>,
): { kind: ProjectKind; params: GenerationParams } | null {
  const kind: ProjectKind = meta.kind === "imageToImage" ? "imageToImage" : "textToImage";
  if (!isRecord(meta.params)) return null;
  const defaults = createDefaultParams(kind);
  const params = { ...defaults } as unknown as Record<string, unknown>;
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = meta.params[key];
    if (value === undefined) continue;
    if (Array.isArray(fallback) ? Array.isArray(value) : typeof value === typeof fallback || fallback === null) {
      params[key] = value;
    }
  }
  params.inputImage = savedImage(meta.params.inputImage);
  const addonTypes = Object.keys(ADDON_LABELS);
  const stepTypes = Object.keys(STEP_MODULE_LABELS);
  params.addons = (params.addons as unknown[])
    .filter((a): a is Addon => isRecord(a) && addonTypes.includes(a.type as string))
    .map((a) => {
      const addon = normalizeAddon(a);
      addon.controlNet.image = savedImage(addon.controlNet.image);
      addon.ipAdapter.image = savedImage(addon.ipAdapter.image);
      return addon;
    });
  params.modules = (params.modules as unknown[])
    .filter((m): m is StepModule => isRecord(m) && stepTypes.includes(m.type as string))
    .map(normalizeStepModule);
  params.styles = (params.styles as unknown[]).filter(
    (st): st is PromptStyle =>
      isRecord(st) &&
      typeof st.name === "string" &&
      typeof st.prompt === "string" &&
      typeof st.negativePrompt === "string",
  );
  return { kind, params: params as unknown as GenerationParams };
}

const SAMPLER_ALIASES: Record<string, string> = {
  ...Object.fromEntries(
    SAMPLERS.flatMap((s) => [
      [s.label.toLowerCase(), s.value],
      [s.value, s.value],
    ]),
  ),
  // A1111's own names
  "euler a": "euler_ancestral",
  "dpm2": "dpm_2",
  "dpm2 a": "dpm_2_ancestral",
};
const SCHEDULER_ALIASES: Record<string, string> = Object.fromEntries(
  SCHEDULERS.flatMap((s) => [
    [s.label.toLowerCase(), s.value],
    [s.value, s.value],
  ]),
);

/** `Steps: 20, Sampler: DPM++ 2M Karras, Size: 512x768, ...` (values may be quoted) */
function parseSettingsLine(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /\s*([\w][\w \-/]*?):\s*("(?:\\.|[^"\\])*"|[^,]*)(?:,|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    if (match[0] === "") break;
    let value = match[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        value = value.slice(1, -1);
      }
    }
    out[match[1].trim().toLowerCase()] = value;
  }
  return out;
}

/** Reads A1111 / Forge style parameters text. Returns only what the text states. */
export function parseParametersText(text: string): Partial<GenerationParams> {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let settingsIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*Steps:\s*\d+/.test(lines[i])) {
      settingsIndex = i;
      break;
    }
  }
  const body = settingsIndex >= 0 ? lines.slice(0, settingsIndex) : lines;
  const negIndex = body.findIndex((l) => l.startsWith("Negative prompt:"));
  const prompt = (negIndex >= 0 ? body.slice(0, negIndex) : body).join("\n").trim();
  const negativePrompt =
    negIndex >= 0
      ? [body[negIndex].slice("Negative prompt:".length), ...body.slice(negIndex + 1)].join("\n").trim()
      : "";

  const result: Partial<GenerationParams> = { prompt, negativePrompt };
  if (settingsIndex < 0) return result;
  const s = parseSettingsLine(lines[settingsIndex]);
  const num = (key: string) => {
    const raw = s[key];
    if (raw === undefined || raw.trim() === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const steps = num("steps");
  if (steps !== undefined) result.steps = steps;
  const cfg = num("cfg scale");
  if (cfg !== undefined) result.cfg = cfg;
  const seed = num("seed");
  if (seed !== undefined) result.seed = seed;
  const clipSkip = num("clip skip");
  if (clipSkip !== undefined) result.clipSkip = clipSkip;
  const denoise = num("denoising strength");
  if (denoise !== undefined) result.denoise = denoise;
  const size = /^(\d+)x(\d+)$/.exec(s.size ?? "");
  if (size) {
    result.width = Number(size[1]);
    result.height = Number(size[2]);
  }
  if (s.model) result.model = s.model;

  let sampler = (s.sampler ?? "").toLowerCase();
  for (const [suffix, scheduler] of [
    [" karras", "karras"],
    [" exponential", "exponential"],
  ] as const) {
    if (sampler.endsWith(suffix)) {
      sampler = sampler.slice(0, -suffix.length);
      result.scheduler = scheduler;
    }
  }
  if (SAMPLER_ALIASES[sampler]) result.sampler = SAMPLER_ALIASES[sampler];
  const schedule = SCHEDULER_ALIASES[(s["schedule type"] ?? s.scheduler ?? "").toLowerCase()];
  if (schedule) result.scheduler = schedule;
  return result;
}

/** What a ComfyUI graph states, as the Rust side found it; values of the wrong type are dropped */
export function paramsFromGraph(found: Record<string, unknown>): Partial<GenerationParams> {
  const out: Record<string, unknown> = {};
  for (const key of ["prompt", "negativePrompt", "model"] as const) {
    if (typeof found[key] === "string") out[key] = found[key];
  }
  for (const key of ["vae", "workflow", "textEncoder", "clipType", "weightDtype", "clipDevice"] as const) {
    if (typeof found[key] === "string" && found[key] !== "") out[key] = found[key];
  }
  for (const key of ["steps", "cfg", "seed", "denoise", "width", "height", "clipSkip"] as const) {
    const raw = found[key];
    const num = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (Number.isFinite(num)) out[key] = num;
  }
  if (typeof found.sampler === "string" && found.sampler.trim() !== "") out.sampler = found.sampler;
  if (typeof found.scheduler === "string" && found.scheduler.trim() !== "") out.scheduler = found.scheduler;
  return out as Partial<GenerationParams>;
}

/**
 * A1111 style parameters text, which this app also writes into its PNGs so other tools (and
 * Civitai) can read the settings. LoRA tags stay in the prompt, as A1111 writes them.
 */
export function a1111Parameters(
  kind: ProjectKind,
  params: GenerationParams,
  prompts: { prompt: string; negativePrompt: string },
  modelHash: string | null,
): string {
  const noComments = (text: string) =>
    text
      .split(/\r?\n/)
      .filter((l) => !/^\s*(#|\/\/)/.test(l))
      .join("\n")
      .trim();
  const quote = (value: string) => (/[,:"\n]/.test(value) ? JSON.stringify(value) : value);
  const sampler = SAMPLERS.find((s) => s.value === params.sampler)?.label ?? params.sampler;
  const scheduler = SCHEDULERS.find((s) => s.value === params.scheduler)?.label ?? params.scheduler;
  const model = params.model.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "");
  const settings: [string, string | number][] = [
    ["Steps", params.steps],
    ["Sampler", sampler],
    ["Schedule type", scheduler],
    ["CFG scale", params.cfg],
    ["Seed", params.seed],
    ["Size", `${params.width}x${params.height}`],
  ];
  if (modelHash) settings.push(["Model hash", modelHash]);
  if (model) settings.push(["Model", model]);
  if (kind === "imageToImage") settings.push(["Denoising strength", params.denoise]);
  if (!isAnimaWorkflow(params.workflow) && params.clipSkip > 1) settings.push(["Clip skip", params.clipSkip]);
  const hires = params.modules.find((m) => m.enabled && m.type === "hiresFix");
  if (hires) {
    if (kind !== "imageToImage") settings.push(["Denoising strength", hires.hiresFix.denoise]);
    settings.push(["Hires upscale", hires.hiresFix.scale]);
    settings.push(["Hires steps", hires.hiresFix.steps]);
    settings.push([
      "Hires upscaler",
      hires.hiresFix.upscaler === "latent" ? `Latent (${hires.hiresFix.latentMethod})` : hires.hiresFix.upscaler,
    ]);
  }
  const refiner = params.modules.find((m) => m.enabled && m.type === "refiner");
  if (refiner?.refiner.model) {
    settings.push(["Refiner", refiner.refiner.model.replace(/\\/g, "/").split("/").pop()!.replace(/\.[^.]+$/, "")]);
    settings.push(["Refiner switch at", refiner.refiner.switchAt]);
  }
  settings.push(["Version", "Latent Studio"]);
  const negative = noComments(prompts.negativePrompt);
  return [
    noComments(prompts.prompt),
    ...(negative ? [`Negative prompt: ${negative}`] : []),
    settings.map(([k, v]) => `${k}: ${quote(String(v))}`).join(", "),
  ].join("\n");
}

/**
 * Merges partial parameters recalled from an external PNG (A1111 or ComfyUI) into the current
 * project's parameters, resetting architecture-specific model fields when switching between
 * SD/SDXL checkpoints and standalone diffusion models (Anima / Krea 2 / MOSS-Image).
 */
export function mergeRecalledParams(
  base: GenerationParams,
  recalled: Partial<GenerationParams>,
  diffusionModels?: string[],
): GenerationParams {
  const wasAnima = isAnimaWorkflow(base.workflow);
  const targetAnima =
    recalled.workflow !== undefined
      ? isAnimaWorkflow(recalled.workflow)
      : recalled.model !== undefined
        ? !!diffusionModels?.includes(recalled.model)
        : wasAnima;

  if (targetAnima && !wasAnima) {
    const model = recalled.model ?? base.model;
    const textEncoder = recalled.textEncoder ?? "";
    return {
      ...base,
      ...recalled,
      workflow: "anima",
      textEncoder,
      vae: recalled.vae ?? "",
      clipType: recalled.clipType ?? inferClipType(model, textEncoder),
    };
  }
  if (!targetAnima && wasAnima) {
    return {
      ...base,
      ...recalled,
      workflow: "auto",
      textEncoder: recalled.textEncoder ?? "",
      vae: recalled.vae ?? "",
      clipType: recalled.clipType ?? "stable_diffusion",
      weightDtype: "default",
      clipDevice: "default",
    };
  }
  return { ...base, ...recalled };
}

