import { useEffect, useMemo, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { KIND_LABELS } from "../defaults";
import { filterItems, loadGalleryThumbnail, peekGalleryThumbnail, type GalleryItem } from "../lib/gallery";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";

/** A thumbnail that loads when it scrolls into view */
export function GalleryThumb({ item, className }: { item: GalleryItem; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { path, url, size, createdAt } = item;
  const [src, setSrc] = useState<string | null>(() => peekGalleryThumbnail({ path, url, size, createdAt }));

  useEffect(() => {
    if (!path) {
      setSrc(url);
      return;
    }
    const cached = peekGalleryThumbnail({ path, url, size, createdAt });
    if (cached) {
      setSrc(cached);
      return;
    }
    setSrc(null);
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void loadGalleryThumbnail({ path, url, size, createdAt }).then((next) => !cancelled && setSrc(next));
    });
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [path, url, size, createdAt]);

  return (
    <div
      ref={ref}
      className={`gallery-thumb ${className ?? ""}`}
      style={{ aspectRatio: item.width && item.height ? `${item.width} / ${item.height}` : undefined }}
    >
      {src ? <img src={src} alt="" draggable={false} /> : <Icon name="image" size={24} />}
    </div>
  );
}

export function revealImage(item: GalleryItem) {
  if (item.file) void revealItemInDir(item.file);
}

interface Props {
  items: GalleryItem[];
  onOpen: (item: GalleryItem) => void;
  onUseParameters: (item: GalleryItem) => void;
  onSendToImageToImage: (item: GalleryItem) => void;
  onDelete: (item: GalleryItem) => void;
  onBrowse: () => void;
  /** Right click on an image */
  onItemMenu: (item: GalleryItem, e: React.MouseEvent) => void;
}

const SHOWN = 200;

/** Drag data of an image dragged from the Gallery panel: its gallery id */
export const GALLERY_DRAG_TYPE = "application/x-latent-studio-gallery-item";

/** Generated images, newest first (the output folder and unsaved images of this session) */
export function Gallery({ items, onOpen, onUseParameters, onSendToImageToImage, onDelete, onBrowse, onItemMenu }: Props) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => filterItems(items, query), [items, query]);

  return (
    <div className="gallery">
      <div className="gallery-toolbar">
        <div className="search-box">
          <input placeholder="Search..." value={query} onChange={(e) => setQuery(e.target.value)} />
          <Icon name="search" size={14} />
        </div>
        <IconButton icon="grid" title="Open the image browser" onClick={onBrowse} />
      </div>
      <div className="gallery-list">
        {filtered.length === 0 && (
          <div className="empty-hint small">{items.length === 0 ? "No images yet" : "No matches"}</div>
        )}
        {filtered.slice(0, SHOWN).map((item) => (
          <div
            key={item.id}
            className="gallery-item"
            title={item.prompt || item.path || ""}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(GALLERY_DRAG_TYPE, item.id);
              e.dataTransfer.effectAllowed = "copy";
            }}
            onContextMenu={(e) => onItemMenu(item, e)}
          >
            <div onClick={() => onOpen(item)}>
              <GalleryThumb item={item} />
            </div>
            <div className="gallery-item-meta">
              <span>{item.kind ? KIND_LABELS[item.kind] : item.path ? "Image" : ""}</span>
              <span>{new Date(item.createdAt).toLocaleString()}</span>
            </div>
            <div className="gallery-item-actions">
              <IconButton
                icon="restore"
                title="Use these parameters"
                size={14}
                disabled={!item.hasParams && !item.params && !item.recalled}
                onClick={() => onUseParameters(item)}
              />
              <IconButton icon="send" title="Send to Image to Image" size={14} onClick={() => onSendToImageToImage(item)} />
              {item.file && <IconButton icon="folder" title="Show in folder" size={14} onClick={() => revealImage(item)} />}
              <IconButton
                icon="trash"
                title={item.path ? "Move to the recycle bin" : "Remove"}
                size={14}
                onClick={() => onDelete(item)}
              />
            </div>
          </div>
        ))}
        {filtered.length > SHOWN && (
          <button type="button" className="link-button small" onClick={onBrowse}>
            {filtered.length - SHOWN} more in the image browser
          </button>
        )}
      </div>
    </div>
  );
}
