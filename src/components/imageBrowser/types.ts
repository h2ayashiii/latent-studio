import type { Gallery, GalleryItem } from "../../lib/gallery";

export interface ImageBrowserProps {
  gallery: Gallery;
  onOpen: (item: GalleryItem) => void;
  onFocusMove?: (item: GalleryItem) => void;
  onUseParameters: (item: GalleryItem) => void;
  onSendToTextToImage?: (item: GalleryItem) => void;
  onSendToImageToImage: (item: GalleryItem) => void;
  onDelete: (items: GalleryItem[]) => void;
  /** Renames saved images with the file name format */
  onRename: (items: GalleryItem[]) => void;
  notify: (kind: "info" | "warning" | "error", message: string) => void;
  /** Restarts ComfyUI started by this app (to use a new output folder) */
  onRestartBackend: () => Promise<void>;
}
