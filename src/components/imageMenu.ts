import type { GalleryItem } from "../lib/gallery";
import { copyImage, saveImageAs } from "../lib/imageActions";
import type { ContextMenuItem } from "./ContextMenu";
import { revealImage } from "./Gallery";

type Notify = (kind: "info" | "warning" | "error", message: string) => void;

export interface ImageMenuActions {
  notify: Notify;
  onUseParameters?: (item: GalleryItem) => void;
  onSendToTextToImage?: (item: GalleryItem) => void;
  onSendToImageToImage?: (item: GalleryItem) => void;
  /** Favorite, rename and delete act on these (the selection), or on the item when not given */
  selection?: GalleryItem[];
  onFavorite?: (items: GalleryItem[], favorite: boolean) => void;
  onRename?: (items: GalleryItem[]) => void;
  onDelete?: (items: GalleryItem[]) => void;
}

function copyText(text: string, notify: Notify) {
  void navigator.clipboard.writeText(text).then(
    () => notify("info", "Copied"),
    () => notify("error", "Could not copy"),
  );
}

/** The right-click menu of an image: parameter actions, file/image actions, and delete */
export function imageMenuItems(item: GalleryItem, actions: ImageMenuActions): ContextMenuItem[] {
  const { notify } = actions;
  const group = actions.selection && actions.selection.length > 1 ? actions.selection : [item];
  const saved = group.filter((i) => i.path);
  const count = group.length > 1 ? ` (${group.length} images)` : "";
  const sendToT2I = actions.onSendToTextToImage ?? actions.onUseParameters;
  const items: (ContextMenuItem | null | false | undefined)[] = [
    sendToT2I && {
      label: "Send to Text to Image",
      disabled: !item.hasParams && !item.params && !item.recalled,
      onSelect: () => sendToT2I(item),
    },
    actions.onSendToImageToImage && {
      label: "Send to Image to Image",
      onSelect: () => actions.onSendToImageToImage!(item),
    },
    { label: "Copy positive prompt", disabled: !item.prompt, onSelect: () => copyText(item.prompt, notify) },
    {
      label: "Copy negative prompt",
      disabled: !item.negativePrompt,
      onSelect: () => copyText(item.negativePrompt, notify),
    },
    { label: "Copy seed", disabled: item.seed === null, onSelect: () => copyText(String(item.seed), notify) },
    "separator",
    {
      label: "Save image as...",
      onSelect: () =>
        void saveImageAs(item).then(
          (dest) => dest && notify("info", `Saved to ${dest}`),
          (e) => notify("error", String(e)),
        ),
    },
    {
      label: "Copy image",
      onSelect: () =>
        void copyImage(item).then(
          () => notify("info", "Copied the image"),
          (e) => notify("error", `Could not copy the image: ${String(e)}`),
        ),
    },
    actions.onRename &&
      saved.length > 0 && { label: `Rename with the file name format${count}`, onSelect: () => actions.onRename!(saved) },
    item.file ? { label: "Show in folder", onSelect: () => revealImage(item) } : null,
    actions.onFavorite &&
      saved.length > 0 && {
        label: (saved.every((i) => i.favorite) ? "Remove from favorites" : "Add to favorites") + count,
        onSelect: () => actions.onFavorite!(saved, !saved.every((i) => i.favorite)),
      },
    actions.onDelete && "separator",
    actions.onDelete && {
      label: (saved.length > 0 ? "Move to the recycle bin" : "Remove") + count,
      danger: true,
      hint: actions.selection ? "Delete" : undefined,
      onSelect: () => actions.onDelete!(group),
    },
  ];
  // Drop empty entries, and separators at the ends or next to each other
  const list = items.filter((i): i is ContextMenuItem => Boolean(i));
  return list.filter(
    (i, n) => i !== "separator" || (n > 0 && n < list.length - 1 && list[n - 1] !== "separator"),
  );
}
