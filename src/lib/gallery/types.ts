import type { GenerationParams, ProjectKind } from "../../types";

/** Types shared by the gallery modules (what the Rust side reports, and the items the screens use) */

export interface GalleryImageMeta {
  width: number;
  height: number;
  latentStudio: Record<string, unknown> | null;
  parameters: string | null;
  comfyGraph: boolean;
  comfyTexts: string[];
  /** Settings found in a ComfyUI graph (keys as in GenerationParams) */
  comfyParams?: Record<string, unknown> | null;
}

/** What the Rust side reports for a file in the output folder (full metadata) */
export interface GalleryFile extends GalleryImageMeta {
  path: string;
  file: string;
  size: number;
  modified: number;
  favorite?: boolean;
}

/** Lightweight image summary returned by `gallery_list` */
export interface GalleryImageSummary {
  path: string;
  file: string;
  size: number;
  modified: number;
  favorite: boolean;
  width: number;
  height: number;
  source: GallerySource;
  kind: ProjectKind | null;
  prompt: string;
  rawPrompt?: string | null;
  negativePrompt: string;
  model: string;
  seed: number | null;
  steps: number | null;
  cfg: number | null;
  hasParams: boolean;
}

export interface GalleryList {
  dir: string;
  /** Folders below the output folder, `/` separated */
  folders: string[];
  images: GalleryImageSummary[];
}

export interface StoreResult {
  image: GalleryFile;
  written: boolean;
}

export interface RenamedImage {
  oldPath: string;
  image: GalleryFile;
}

export type GallerySource = "latentStudio" | "parameters" | "comfyui" | "none";

export interface GalleryItem {
  /** Relative path in the output folder, or a session id for images that are not saved */
  id: string;
  /** Relative path in the output folder (`/` separated); null for images only in this session */
  path: string | null;
  /** Absolute path */
  file: string | null;
  url: string;
  width: number;
  height: number;
  size: number | null;
  createdAt: number;
  kind: ProjectKind | null;
  /** Full parameters, from images made by this app */
  params: GenerationParams | null;
  /** The prompts as sent, when wildcards or choices changed them (this app's images) */
  expanded: { prompt: string; negativePrompt: string } | null;
  /** Parameters read from another tool's text (A1111 style), only what it states */
  recalled: Partial<GenerationParams> | null;
  source: GallerySource;
  prompt: string;
  negativePrompt: string;
  model: string;
  seed: number | null;
  steps?: number | null;
  cfg?: number | null;
  /** Whether the image has parameters that can be loaded / applied */
  hasParams?: boolean;
  /** True when full metadata (`params` / `recalled`) has been hydrated */
  detailsLoaded?: boolean;
  /** Precomputed lowercase search haystack */
  searchText?: string;
  favorite: boolean;
}

export interface GallerySettings {
  fileNameFormat: string;
  folderFormat: string;
}

/** The output folder (ComfyUI's output, which is the gallery) */
export interface OutputInfo {
  path: string;
  defaultPath: string;
  isDefault: boolean;
}
