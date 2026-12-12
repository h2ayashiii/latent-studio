import type { GenerationParams, ProjectKind } from "../../types";

/** Types shared by the gallery modules (what the Rust side reports, and the items the screens use) */

/** What the Rust side reports for a file in the output folder */
export interface GalleryFile {
  path: string;
  file: string;
  size: number;
  modified: number;
  width: number;
  height: number;
  latentStudio: Record<string, unknown> | null;
  parameters: string | null;
  comfyGraph: boolean;
  comfyTexts: string[];
  /** Settings found in a ComfyUI graph (keys as in GenerationParams) */
  comfyParams?: Record<string, unknown> | null;
  favorite?: boolean;
}

export interface GalleryList {
  dir: string;
  /** Folders below the output folder, `/` separated */
  folders: string[];
  images: GalleryFile[];
}

export interface StoreResult {
  image: GalleryFile;
  written: boolean;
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
