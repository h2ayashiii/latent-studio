import { useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { KIND_LABELS } from "../defaults";
import { filterItems, loadGalleryThumbnail, peekGalleryThumbnail, type GalleryItem } from "../lib/gallery";
import { observeOnceVisible } from "../lib/observeVisible";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";

const DATE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });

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
    const stop = observeOnceVisible(el, () => {
      void loadGalleryThumbnail({ path, url, size, createdAt }).then((next) => !cancelled && setSrc(next));
    });
    return () => {
      cancelled = true;
      stop();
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
  if (item.file && isTauri()) void revealItemInDir(item.file).catch(() => undefined);
}

interface Props {
  items: GalleryItem[];
  onOpen: (item: GalleryItem) => void;
  onFocusMove?: (item: GalleryItem) => void;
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
export function Gallery({ items, onOpen, onFocusMove, onUseParameters, onSendToImageToImage, onDelete, onBrowse, onItemMenu }: Props) {
  const [query, setQuery] = useState("");
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const filtered = useMemo(() => filterItems(items, query), [items, query]);
  const visible = useMemo(() => filtered.slice(0, SHOWN), [filtered]);

  const moveFocus = (delta: number) => {
    if (visible.length === 0) return;
    const currentIdx = focusedId ? visible.findIndex((i) => i.id === focusedId) : -1;
    const nextIdx =
      currentIdx < 0
        ? delta >= 0
          ? 0
          : visible.length - 1
        : Math.max(0, Math.min(visible.length - 1, currentIdx + delta));
    const next = visible[nextIdx];
    setFocusedId(next.id);
    onFocusMove?.(next);
    const el = itemRefs.current.get(next.id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="gallery">
      <div className="gallery-toolbar">
        <div className="search-box">
          <input placeholder="Search..." value={query} onChange={(e) => setQuery(e.target.value)} />
          <Icon name="search" size={14} />
        </div>
      </div>
      <div
        className="gallery-list"
        onKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
          if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
            e.preventDefault();
            moveFocus(-1);
          } else if (e.key === "ArrowDown" || e.key === "ArrowRight") {
            e.preventDefault();
            moveFocus(1);
          } else if (
            e.key === "Enter" &&
            focusedId &&
            !(e.target instanceof Element && e.target.closest("button"))
          ) {
            const target = visible.find((i) => i.id === focusedId);
            if (target) {
              e.preventDefault();
              onOpen(target);
            }
          } else if (e.key === "Delete" && focusedId) {
            const target = visible.find((i) => i.id === focusedId);
            if (target) {
              e.preventDefault();
              onDelete(target);
            }
          }
        }}
      >
        {filtered.length === 0 && (
          <div className="empty-hint small">{items.length === 0 ? "No images yet" : "No matches"}</div>
        )}
        {visible.map((item) => (
          <div
            key={item.id}
            ref={(el) => {
              if (el) itemRefs.current.set(item.id, el);
              else itemRefs.current.delete(item.id);
            }}
            tabIndex={0}
            className={`gallery-item ${focusedId === item.id ? "focused" : ""}`}
            title={item.prompt || item.path || ""}
            draggable
            onFocus={() => setFocusedId(item.id)}
            onMouseDown={() => setFocusedId(item.id)}
            onDragStart={(e) => {
              e.dataTransfer.setData(GALLERY_DRAG_TYPE, item.id);
              e.dataTransfer.effectAllowed = "copy";
            }}
            onContextMenu={(e) => {
              setFocusedId(item.id);
              onItemMenu(item, e);
            }}
          >
            <div onClick={() => onOpen(item)}>
              <GalleryThumb item={item} />
            </div>
            <div className="gallery-item-meta">
              <span>{item.kind ? KIND_LABELS[item.kind] : item.path ? "Image" : ""}</span>
              <span>{DATE_TIME_FORMAT.format(item.createdAt)}</span>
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
