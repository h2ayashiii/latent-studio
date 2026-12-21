import { invoke, isTauri } from "@tauri-apps/api/core";
import type { WildcardFiles } from "./prompt/wildcards";
import type { GeneratedImage, GenerationParams, InputImage, ProjectKind } from "../types";
import { newId } from "../defaults";
import type { ImageRef } from "./comfy/client";
import type { ComfyConnection } from "./comfy/connection";
import { filenamePrefix, METADATA_KEY, metadataFor, readGalleryImage, type GalleryItem } from "./gallery";
import { addonImage, applyStyles, buildWorkflow, preparePrompts } from "./comfy/workflow";
import type { ComfyOptions } from "./useComfy";
import { renderPlaceholder } from "./mockGenerator";

export interface GenerationCallbacks {
  onProgress: (current: number, total: number, label: string) => void;
  onPreview: (url: string) => void;
  onWarning: (message: string) => void;
  signal: AbortSignal;
  /** Puts a result into the gallery (the output folder); resolves null when there is no gallery */
  store?: (ref: ImageRef, data: Uint8Array, image: StoredImage) => Promise<GalleryItem | null>;
  /** ComfyUI's filename_prefix (folder and name start); defaults to today's folder */
  filenamePrefix?: string;
  /**
   * ComfyUI's output folder is the gallery folder (the app's own ComfyUI). Input images from the
   * gallery are then loaded from there instead of being uploaded again.
   */
  outputIsGallery?: boolean;
}

/** What the gallery needs to name an image and write its parameters */
export interface StoredImage {
  seed: number;
  params: GenerationParams;
  /** The prompts as sent (styles, wildcards and choices applied) */
  prompts: { prompt: string; negativePrompt: string };
  width: number;
  height: number;
}

const INPUT_SUBFOLDER = "latent-studio";

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mimeType: string } {
  const [header, base64] = dataUrl.split(",", 2);
  const mimeType = /data:([^;]+)/.exec(header)?.[1] ?? "image/png";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, mimeType };
}

async function urlToBytes(url: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (url.startsWith("data:")) return dataUrlToBytes(url);
  const blob = await (await fetch(url)).blob();
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type || "image/png" };
}

async function shortHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

function mimeOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  return ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
}

/** Wildcard files, read when the prompt or a style uses `__name__` or `<wildcard:name>`; null outside the desktop app */
export async function loadWildcards(params: GenerationParams): Promise<WildcardFiles | null> {
  if (!isTauri()) return null;
  const texts = [params.prompt, params.negativePrompt, ...params.styles.flatMap((s) => [s.prompt, s.negativePrompt])];
  if (!texts.some((t) => t.includes("__") || /<wildcard:/i.test(t))) return {};
  return (await invoke<{ files: WildcardFiles }>("wildcards_list")).files;
}

/** Runs one generation (all batches) on ComfyUI */
export async function generateWithComfy(
  connection: ComfyConnection,
  kind: ProjectKind,
  params: GenerationParams,
  callbacks: GenerationCallbacks,
  available: Pick<ComfyOptions, "loras" | "embeddings"> & Partial<Pick<ComfyOptions, "nodes">> | null,
): Promise<GeneratedImage[]> {
  const client = connection.client;

  /** The name LoadImage takes for an input image */
  const loadName = async (input: InputImage): Promise<string> => {
    if (input.outputPath && callbacks.outputIsGallery) {
      // LoadImage reads `<path> [output]` from ComfyUI's output folder: no second copy in input/
      return `${input.outputPath} [output]`;
    }
    const { bytes, mimeType } =
      input.outputPath && isTauri()
        ? { bytes: await readGalleryImage(input.outputPath), mimeType: mimeOf(input.outputPath) }
        : await urlToBytes(input.url);
    // Name by content so the same image is uploaded once
    const filename = `${await shortHash(bytes)}.${EXTENSIONS[mimeType] ?? "png"}`;
    return client.uploadImage(bytes, filename, INPUT_SUBFOLDER, mimeType);
  };

  let inputImageName: string | undefined;
  if (kind === "imageToImage") {
    if (!params.inputImage) throw new Error("Select an input image");
    inputImageName = await loadName(params.inputImage);
  }
  const addonImages: Record<string, string> = {};
  for (const addon of params.addons) {
    const image = addon.enabled ? addonImage(addon) : null;
    if (image) addonImages[addon.id] = await loadName(image);
  }
  const wildcards = await loadWildcards(params);
  const prefix = callbacks.filenamePrefix ?? filenamePrefix();
  let storeFailed = false;

  const produced: GeneratedImage[] = [];
  const createdBlobUrls: string[] = [];
  let previewUrl: string | null = null;
  try {
    for (let batch = 0; batch < params.batches; batch++) {
      const seed = params.seed + batch * params.batchSize;
      const workflow = buildWorkflow({
        kind,
        params,
        seed,
        inputImageName,
        filenamePrefix: prefix,
        loras: available?.loras,
        embeddings: available?.embeddings,
        nodes: available?.nodes,
        addonImages,
        wildcards,
      });
      if (batch === 0) {
        if (workflow.skippedSteps.length > 0) {
          callbacks.onWarning(`Not supported yet, skipped: ${workflow.skippedSteps.join(", ")}`);
        }
        for (const warning of workflow.warnings) callbacks.onWarning(warning);
      }
      const batchLabel = params.batches > 1 ? ` (batch ${batch + 1}/${params.batches})` : "";
      callbacks.onProgress(0, 1, `Queued${batchLabel}`);

      const refs = await connection.execute(workflow.prompt, {
        outputNodeId: workflow.outputNodeId,
        signal: callbacks.signal,
        extraPngInfo: { [METADATA_KEY]: metadataFor(kind, { ...params, seed }, workflow.expanded) },
        onNodeStart: (nodeId) => {
          const label = workflow.nodeLabels[nodeId] ?? workflow.prompt[nodeId]?.class_type ?? "Processing";
          callbacks.onProgress(0, 1, `${label}${batchLabel}`);
        },
        onProgress: (p) =>
          callbacks.onProgress(p.value, p.max, `${workflow.nodeLabels[p.nodeId] ?? "Processing"}${batchLabel}`),
        onPreview: (image) => {
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = URL.createObjectURL(new Blob([image.data as BlobPart], { type: image.mimeType }));
          callbacks.onPreview(previewUrl);
        },
      });

      for (const [index, ref] of refs.entries()) {
        const { data, contentType } = await client.viewImage(ref);
        let storedItem: GalleryItem | null = null;
        if (callbacks.store && !storeFailed) {
          try {
            const prepared = workflow.expanded ?? applyStyles(params.styles, params.prompt, params.negativePrompt);
            storedItem = await callbacks.store(ref, data, {
              seed,
              params: { ...params, seed },
              prompts: prepared,
              width: workflow.width,
              height: workflow.height,
            });
          } catch (e) {
            storeFailed = true;
            callbacks.onWarning(`Could not add the image to the gallery: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        let url: string;
        if (storedItem?.url) {
          url = storedItem.url;
        } else {
          url = URL.createObjectURL(new Blob([data as BlobPart], { type: contentType }));
          createdBlobUrls.push(url);
        }
        produced.push({
          id: newId("image"),
          url,
          width: workflow.width,
          height: workflow.height,
          seed,
          batchIndex: index,
          kind,
          createdAt: Date.now(),
          params: { ...params, seed },
          source: { filename: ref.filename, subfolder: ref.subfolder },
          galleryPath: storedItem?.path ?? undefined,
          expanded: workflow.expanded,
        });
      }
    }
  } catch (e) {
    for (const url of createdBlobUrls) URL.revokeObjectURL(url);
    throw e;
  } finally {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }
  return produced;
}

const STEP_INTERVAL_MS = 40;

/** Stand-in when ComfyUI is not connected: fake progress and placeholder images */
export async function generateSimulated(
  kind: ProjectKind,
  params: GenerationParams,
  callbacks: GenerationCallbacks,
): Promise<GeneratedImage[]> {
  const wildcards = await loadWildcards(params);
  const produced: GeneratedImage[] = [];
  for (let batch = 0; batch < params.batches; batch++) {
    const seed = params.seed + batch * params.batchSize;
    // Same prompt checks as with ComfyUI: syntax errors stop, warnings are shown
    const prepared = preparePrompts(params, { seed, wildcards });
    for (const warning of prepared.warnings) callbacks.onWarning(warning);
    const batchLabel = params.batches > 1 ? ` (batch ${batch + 1}/${params.batches})` : "";
    for (let step = 1; step <= params.steps; step++) {
      if (callbacks.signal.aborted) return produced;
      callbacks.onProgress(step, params.steps, `Sampling (simulated)${batchLabel}`);
      await new Promise((r) => setTimeout(r, STEP_INTERVAL_MS));
    }
    for (let i = 0; i < params.batchSize; i++) {
      const image = await renderPlaceholder(params, seed + i);
      produced.push({
        id: newId("image"),
        ...image,
        seed,
        batchIndex: i,
        kind,
        createdAt: Date.now(),
        params: { ...params, seed },
        expanded: prepared.expanded,
      });
    }
  }
  return produced;
}
