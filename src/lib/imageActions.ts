import { invoke, isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { GalleryItem } from "./gallery";

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** The file name offered when saving: the file's own name, without its folder */
export function saveName(item: GalleryItem, mimeType?: string): string {
  const own = item.path?.split("/").pop() ?? item.file?.split(/[\\/]/).pop();
  if (own) return own;
  const ext = (mimeType && EXTENSIONS[mimeType]) || "png";
  return `${item.seed !== null ? `seed-${item.seed}` : "image"}.${ext}`;
}

async function fetchImage(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not read the image (${response.status})`);
  return response.blob();
}

/**
 * Saves the full image (not the thumbnail) where the user chooses. Images in the output folder are copied as they
 * are, with their parameters. Returns the path, or null when cancelled.
 */
export async function saveImageAs(item: GalleryItem): Promise<string | null> {
  if (!isTauri()) {
    const blob = await fetchImage(item.url);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = saveName(item, blob.type);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    return link.download;
  }
  const blob = item.path ? null : await fetchImage(item.url);
  const name = saveName(item, blob?.type);
  const ext = name.includes(".") ? name.split(".").pop()! : "png";
  const dest = await save({ defaultPath: name, filters: [{ name: "Image", extensions: [ext] }] });
  if (!dest) return null;
  if (item.path) {
    await invoke("gallery_export", { path: item.path, dest });
  } else {
    await invoke("gallery_export_bytes", new Uint8Array(await blob!.arrayBuffer()), {
      headers: { "x-dest": encodeURIComponent(dest) },
    });
  }
  return dest;
}

/** Copies the full image to the clipboard (as PNG, which is what the clipboard takes) */
export async function copyImage(item: GalleryItem): Promise<void> {
  let blob = await fetchImage(item.url);
  if (blob.type !== "image/png") blob = await toPng(blob);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

async function toPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("Could not convert the image"))), "image/png"),
  );
}
