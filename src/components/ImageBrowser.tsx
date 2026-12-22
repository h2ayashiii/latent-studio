import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_IMAGES_FILTER,
  DEFAULT_IMAGES_SORT,
  loadImagesFilter,
  loadImagesSort,
  saveImagesFilter,
  saveImagesSort,
} from "../lib/browserPrefs";
import {
  filterItems,
  formatFolder,
  imageModels,
  sortItems,
  type GalleryItem,
  type GallerySource,
  type ImageSort,
} from "../lib/gallery";
import { useVirtualGrid } from "../lib/useVirtualGrid";
import { GalleryThumb } from "./Gallery";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";
import { ConfirmDialog } from "./ConfirmDialog";
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from "./ContextMenu";
import { imageMenuItems } from "./imageMenu";
import { Details, SOURCE_LABELS } from "./imageBrowser/Details";
import { NewFolderInput } from "./imageBrowser/NewFolderInput";
import { NameSettings } from "./imageBrowser/Settings";
import type { ImageBrowserProps as Props } from "./imageBrowser/types";

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

type ImageView =
  | { kind: "generated" }
  | { kind: "favorites" }
  | { kind: "all" }
  | { kind: "folder"; folder: string };

type ConfirmAction =
  | { kind: "deleteFolder"; folder: string; count: number }
  | { kind: "emptyOutput"; count: number };

/** Remembered while the app is running so switching tabs restores folder, selection and details */
const imageBrowserSession: {
  view: ImageView;
  selected: string[];
  focusId: string | null;
  anchor: string | null;
  query: string;
  scrollTop: number;
} = {
  view: { kind: "generated" },
  selected: [],
  focusId: null,
  anchor: null,
  query: "",
  scrollTop: 0,
};

/** Drag data of images dragged from the grid: their paths in the output folder (JSON) */
const DRAG_TYPE = "application/x-latent-studio-images";

/** Fixed card height for 1:1 thumbnail + padding/border + single footer row */
const imageCardHeight = (cardWidth: number) => Math.ceil(cardWidth + 28);

/** The folder of an image in the output folder ("" for the output folder itself); null for unsaved images */
function folderOf(item: GalleryItem): string | null {
  if (!item.path) return null;
  const at = item.path.lastIndexOf("/");
  return at < 0 ? "" : item.path.slice(0, at);
}

/** Images browser: Generated Images (Output) by default, Favorite Images, All Images, and Folders */
export function ImageBrowser({ gallery, onDelete, onRename, notify, onRestartBackend, ...actions }: Props) {
  const [query, setQuery] = useState(() => imageBrowserSession.query);
  const deferredQuery = useDeferredValue(query);
  /** "all", "source:<GallerySource>", or "model:<model name>" */
  const [filter, setFilter] = useState(loadImagesFilter);
  const [view, setView] = useState<ImageView>(() => imageBrowserSession.view);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** Parent folder path when creating a new folder ("" = root Image folder), or null */
  const [addingFolder, setAddingFolder] = useState<string | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [sort, setSort] = useState<ImageSort>(loadImagesSort);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(imageBrowserSession.selected));
  const [focusId, setFocusId] = useState<string | null>(() => imageBrowserSession.focusId);
  const [showSettings, setShowSettings] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [selecting, setSelecting] = useState(false);
  const anchor = useRef<string | null>(imageBrowserSession.anchor);
  const viewRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const gridAreaRef = useRef<HTMLDivElement>(null);
  const virtualGridRef = useRef<HTMLDivElement>(null);
  const selectionBoxRef = useRef<HTMLDivElement>(null);
  const marqueeCleanupRef = useRef<(() => void) | null>(null);
  const { items, refresh, loadDetails } = gallery;

  useEffect(() => {
    if (gallery.available && gallery.dir === null) {
      void refresh();
    }
  }, [gallery.available, gallery.dir, refresh]);

  useEffect(() => () => marqueeCleanupRef.current?.(), []);

  // Persist filter and sort across app restarts
  useEffect(() => {
    saveImagesFilter(filter);
  }, [filter]);
  useEffect(() => {
    saveImagesSort(sort);
  }, [sort]);

  // Keep view, selection, focused item and search in memory across tab switches
  useEffect(() => {
    imageBrowserSession.view = view;
    imageBrowserSession.selected = Array.from(selected);
    imageBrowserSession.focusId = focusId;
    imageBrowserSession.anchor = anchor.current;
    imageBrowserSession.query = query;
  }, [view, selected, focusId, query]);

  // Restore scroll position when returning to the Images tab and save it on leave
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (imageBrowserSession.scrollTop > 0) {
      el.scrollTop = imageBrowserSession.scrollTop;
    }
    return () => {
      imageBrowserSession.scrollTop = el.scrollTop;
    };
  }, []);

  const resetFilterAndSort = () => {
    setFilter(DEFAULT_IMAGES_FILTER);
    setSort(DEFAULT_IMAGES_SORT);
  };

  const outputTop = useMemo(
    () => formatFolder(gallery.settings.folderFormat, new Date()).split("/")[0],
    [gallery.settings.folderFormat],
  );

  const generatedItems = useMemo(
    () => items.filter((i) => !i.path || i.path.startsWith(`${outputTop}/`)),
    [items, outputTop],
  );

  const models = useMemo(() => imageModels(items), [items]);

  // Reset a model filter if that model is no longer in the list (e.g. after deleting images)
  useEffect(() => {
    if (filter.startsWith("model:") && items.length > 0 && !models.includes(filter.slice("model:".length))) {
      setFilter("all");
    }
  }, [filter, models, items.length]);

  const selectView = (next: ImageView) => {
    setView(next);
    setSelected(new Set());
    setFocusId(null);
    anchor.current = null;
  };

  const shown = useMemo(() => {
    const favoritesOnly = view.kind === "favorites";
    const source: GallerySource | "all" = filter.startsWith("source:")
      ? (filter.slice("source:".length) as GallerySource)
      : "all";
    const model = filter.startsWith("model:") ? filter.slice("model:".length) : null;
    const list = filterItems(items, deferredQuery, source, favoritesOnly, model).filter((i) => {
      if (view.kind === "generated") return !i.path || i.path.startsWith(`${outputTop}/`);
      if (view.kind === "folder") return folderOf(i) === view.folder;
      return true;
    });
    return sortItems(list, sort);
  }, [items, deferredQuery, filter, view, sort, outputTop]);

  const virtual = useVirtualGrid({
    scrollRef,
    gridRef: virtualGridRef,
    count: shown.length,
    minCardWidth: 170,
    gap: 10,
    cardHeightForWidth: imageCardHeight,
  });

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const f = folderOf(item);
      if (f !== null) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  /** Output folder first (with its subfolders), then user folders sorted alphabetically */
  const displayedFolders = useMemo(() => {
    const outputPrefix = `${outputTop}/`;
    const outputSubs = gallery.folders.filter((f) => f.startsWith(outputPrefix));
    const others = gallery.folders.filter((f) => f !== outputTop && !f.startsWith(outputPrefix));
    return [outputTop, ...outputSubs, ...others];
  }, [gallery.folders, outputTop]);

  const rootName = gallery.dir?.split(/[\\/]/).filter(Boolean).pop() ?? "Image";

  const moveTo = async (paths: string[], target: string) => {
    const pathSet = new Set(paths);
    const list = items.filter((i) => i.path && pathSet.has(i.path));
    if (list.length === 0) return;
    try {
      if (target && !gallery.folders.includes(target)) {
        await gallery.createFolder(target);
      }
      const n = await gallery.move(list, target);
      if (n > 0) {
        notify("info", `Moved ${n === 1 ? "1 image" : `${n} images`} to ${target || rootName}`);
        setSelected(new Set());
        setFocusId(null);
      }
    } catch (e) {
      notify("error", String(e));
    }
  };

  /** Drop target props of a folder or Generated Images in the sidebar */
  const dropProps = (target: string, dropId = target) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(dropId);
    },
    onDragLeave: () => setDropTarget((t) => (t === dropId ? null : t)),
    onDrop: (e: React.DragEvent) => {
      const data = e.dataTransfer.getData(DRAG_TYPE);
      setDropTarget(null);
      if (!data) return;
      e.preventDefault();
      void moveTo(JSON.parse(data) as string[], target);
    },
  });

  const createFolder = (name: string) => {
    setAddingFolder(null);
    void gallery
      .createFolder(name)
      .then((created) => notify("info", `Created the folder ${created}`))
      .catch((e) => notify("error", String(e)));
  };

  const commitRenameFolder = (oldPath: string, newName: string) => {
    setRenamingFolder(null);
    const currentBase = oldPath.split("/").pop() ?? oldPath;
    if (newName === currentBase) return;
    void gallery
      .renameFolder(oldPath, newName)
      .then((renamed) => {
        if (renamed !== oldPath) {
          notify("info", `Renamed folder to ${renamed}`);
          const oldPrefix = `${oldPath}/`;
          setView((v) => {
            if (v.kind !== "folder") return v;
            if (v.folder === oldPath) return { kind: "folder", folder: renamed };
            if (v.folder.startsWith(oldPrefix)) {
              return { kind: "folder", folder: `${renamed}/${v.folder.slice(oldPrefix.length)}` };
            }
            return v;
          });
        }
      })
      .catch((e) => notify("error", String(e)));
  };

  const countImagesInSubtree = (folder: string) => {
    const prefix = `${folder}/`;
    return items.filter((i) => i.path && i.path.startsWith(prefix)).length;
  };

  const openFolderMenu = (f: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const isOutput = f === outputTop;
    const existsOnDisk = gallery.folders.includes(f);
    const menuItems: ContextMenuItem[] = [
      {
        label: "Open in Explorer",
        disabled: !existsOnDisk,
        onSelect: () => void gallery.openFolder(f).catch((err) => notify("error", String(err))),
      },
      {
        label: "New subfolder",
        onSelect: () => setAddingFolder(f),
      },
    ];
    if (isOutput) {
      const count = items.filter((i) => i.path && i.path.startsWith(`${outputTop}/`)).length;
      menuItems.push("separator", {
        label: "Empty folder",
        danger: true,
        disabled: count === 0,
        onSelect: () => setConfirm({ kind: "emptyOutput", count }),
      });
    } else {
      const count = countImagesInSubtree(f);
      menuItems.push(
        "separator",
        {
          label: "Rename",
          onSelect: () => setRenamingFolder(f),
        },
        {
          label: "Delete",
          danger: true,
          onSelect: () => setConfirm({ kind: "deleteFolder", folder: f, count }),
        },
      );
    }
    setMenu({ x: e.clientX, y: e.clientY, items: menuItems });
  };

  const executeConfirm = () => {
    if (!confirm) return;
    const action = confirm;
    setConfirm(null);
    if (action.kind === "deleteFolder") {
      const target = action.folder;
      void gallery
        .deleteFolder(target)
        .then(() => {
          notify("info", `Moved folder ${target} to the recycle bin`);
          const prefix = `${target}/`;
          setView((v) => (v.kind === "folder" && (v.folder === target || v.folder.startsWith(prefix)) ? { kind: "generated" } : v));
        })
        .catch((e) => notify("error", String(e)));
    } else if (action.kind === "emptyOutput") {
      const toDelete = items.filter((i) => i.path && i.path.startsWith(`${outputTop}/`));
      if (toDelete.length > 0) {
        void gallery
          .remove(toDelete)
          .then((n) => notify("info", n === 1 ? "Moved to the recycle bin" : `Moved ${n} images to the recycle bin`))
          .catch((e) => notify("error", String(e)));
      }
    }
  };

  const favoriteCount = useMemo(() => items.filter((i) => i.favorite).length, [items]);
  const favorite = (list: GalleryItem[], value: boolean) =>
    void gallery.setFavorite(list, value).catch((e) => notify("error", String(e)));

  // Drop selections that are no longer there
  useEffect(() => {
    setSelected((s) => {
      if (s.size === 0) return s;
      const ids = new Set(items.map((i) => i.id));
      let changed = false;
      for (const id of s) {
        if (!ids.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return s;
      const next = new Set<string>();
      for (const id of s) {
        if (ids.has(id)) next.add(id);
      }
      return next;
    });
  }, [items]);

  const focus = useMemo(() => items.find((i) => i.id === focusId) ?? null, [items, focusId]);
  const selectedItems = useMemo(() => shown.filter((i) => selected.has(i.id)), [shown, selected]);

  // Load full metadata on demand when the user selects an image in the grid
  useEffect(() => {
    if (focus?.path && !focus.detailsLoaded && focus.hasParams) {
      void loadDetails(focus);
    }
  }, [focus, loadDetails]);

  const startMarquee = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".model-card")) return;
    marqueeCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const additive = e.ctrlKey || e.metaKey;
    const base = additive ? new Set(selected) : new Set<string>();
    const scrollHost = scrollRef.current;
    const gridEl = virtualGridRef.current;
    const startScrollTop = scrollHost?.scrollTop ?? 0;
    const startScrollLeft = scrollHost?.scrollLeft ?? 0;
    const gridRect = gridEl?.getBoundingClientRect() ?? null;
    const { columns, cardWidth, cardHeight, rowStride, gap } = virtual;
    const colStride = cardWidth + gap;
    const totalRows = Math.ceil(shown.length / columns);
    let moved = false;
    let prevSet = new Set(base);
    let rafId = 0;
    let lastX = startX;
    let lastY = startY;

    const applyFrame = () => {
      rafId = 0;
      const dx = (scrollHost?.scrollLeft ?? 0) - startScrollLeft;
      const dy = (scrollHost?.scrollTop ?? 0) - startScrollTop;
      const box = selectionBoxRef.current;
      const left = Math.min(startX, lastX);
      const right = Math.max(startX, lastX);
      const top = Math.min(startY, lastY);
      const bottom = Math.max(startY, lastY);
      if (box) {
        box.style.display = "block";
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${right - left}px`;
        box.style.height = `${bottom - top}px`;
      }
      const next = new Set(base);
      let lastHit: string | null = null;
      if (gridRect && shown.length > 0) {
        const relLeft = left - (gridRect.left - dx);
        const relRight = right - (gridRect.left - dx);
        const relTop = top - (gridRect.top - dy);
        const relBottom = bottom - (gridRect.top - dy);
        const r0 = Math.max(0, Math.floor(relTop / rowStride));
        const r1 = Math.min(totalRows - 1, Math.floor(relBottom / rowStride));
        const c0 = Math.max(0, Math.floor(relLeft / colStride));
        const c1 = Math.min(columns - 1, Math.floor(relRight / colStride));
        for (let r = r0; r <= r1; r++) {
          const cardTop = r * rowStride;
          const cardBottom = cardTop + cardHeight;
          if (cardBottom < relTop || cardTop > relBottom) continue;
          for (let c = c0; c <= c1; c++) {
            const idx = r * columns + c;
            if (idx >= shown.length) break;
            const cardLeft = c * colStride;
            const cardRight = cardLeft + cardWidth;
            if (cardRight >= relLeft && cardLeft <= relRight) {
              const id = shown[idx].id;
              next.add(id);
              lastHit = id;
            }
          }
        }
      }
      const changed = next.size !== prevSet.size || Array.from(next).some((id) => !prevSet.has(id));
      if (changed) {
        prevSet = next;
        setSelected(next);
        if (lastHit) {
          anchor.current = lastHit;
          setFocusId(lastHit);
        }
      }
    };

    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      if (!moved) {
        moved = true;
        setSelecting(true);
      }
      ev.preventDefault();
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!rafId) rafId = requestAnimationFrame(applyFrame);
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (selectionBoxRef.current) selectionBoxRef.current.style.display = "none";
      setSelecting(false);
      marqueeCleanupRef.current = null;
    };

    const onUp = () => {
      const didMove = moved;
      cleanup();
      if (!didMove && !additive) {
        setSelected(new Set());
        setFocusId(null);
      }
    };

    marqueeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const click = (item: GalleryItem, e: React.MouseEvent) => {
    if (e.shiftKey && anchor.current) {
      const a = shown.findIndex((i) => i.id === anchor.current);
      const b = shown.findIndex((i) => i.id === item.id);
      if (a >= 0 && b >= 0) {
        const range = shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.id);
        setSelected(new Set([...(e.ctrlKey || e.metaKey ? selected : []), ...range]));
        setFocusId(item.id);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      setSelected(next);
    } else {
      setSelected(new Set([item.id]));
    }
    anchor.current = item.id;
    setFocusId(item.id);
  };

  const remove = (list: GalleryItem[]) => {
    if (list.length === 0) return;
    onDelete(list);
  };

  /** Right click: the image's menu. An image outside the selection is selected first, as in file managers */
  const openMenu = (item: GalleryItem, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    let selection = selectedItems;
    if (!selected.has(item.id)) {
      setSelected(new Set([item.id]));
      anchor.current = item.id;
      selection = [item];
    }
    setFocusId(item.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: imageMenuItems(item, {
        ...actions,
        notify,
        selection,
        onFavorite: gallery.available ? favorite : undefined,
        onRename: gallery.available ? onRename : undefined,
        onDelete: remove,
      }),
    });
  };

  const openFoldersAreaMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "New folder",
          onSelect: () => setAddingFolder(""),
        },
        {
          label: "Open in Explorer",
          onSelect: () => void gallery.openFolder("").catch((err) => notify("error", String(err))),
        },
      ],
    });
  };

  const scrollIndexIntoView = (index: number) => {
    const scrollEl = scrollRef.current;
    const gridEl = virtualGridRef.current;
    if (!scrollEl || !gridEl) return;
    const row = Math.floor(index / virtual.columns);
    const gridTop = Math.max(0, gridEl.offsetTop - scrollEl.offsetTop);
    const itemTop = gridTop + row * virtual.rowStride;
    const itemBottom = itemTop + virtual.cardHeight;
    if (itemTop < scrollEl.scrollTop) {
      scrollEl.scrollTop = itemTop;
    } else if (itemBottom > scrollEl.scrollTop + scrollEl.clientHeight) {
      scrollEl.scrollTop = itemBottom - scrollEl.clientHeight;
    }
  };

  const moveFocusByKey = (delta: number, shiftKey: boolean) => {
    if (shown.length === 0) return;
    const currentIdx = focusId ? shown.findIndex((i) => i.id === focusId) : -1;
    const nextIdx =
      currentIdx < 0
        ? delta >= 0
          ? 0
          : shown.length - 1
        : Math.max(0, Math.min(shown.length - 1, currentIdx + delta));
    const next = shown[nextIdx];
    if (shiftKey && anchor.current) {
      const a = shown.findIndex((i) => i.id === anchor.current);
      if (a >= 0) {
        const range = shown.slice(Math.min(a, nextIdx), Math.max(a, nextIdx) + 1).map((i) => i.id);
        setSelected(new Set(range));
        setFocusId(next.id);
        scrollIndexIntoView(nextIdx);
        actions.onFocusMove?.(next);
        viewRef.current?.focus({ preventScroll: true });
        return;
      }
    }
    setSelected(new Set([next.id]));
    setFocusId(next.id);
    anchor.current = next.id;
    scrollIndexIntoView(nextIdx);
    actions.onFocusMove?.(next);
    viewRef.current?.focus({ preventScroll: true });
  };

  const isDefaultFilterSort = filter === DEFAULT_IMAGES_FILTER && sort === DEFAULT_IMAGES_SORT;

  return (
    <div
      ref={viewRef}
      className="models-view images-view"
      tabIndex={-1}
      onKeyDown={(e) => {
        const inField =
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement;
        if (confirm || menu || inField) return;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          moveFocusByKey(-1, e.shiftKey);
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          moveFocusByKey(1, e.shiftKey);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          moveFocusByKey(-virtual.columns, e.shiftKey);
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          moveFocusByKey(virtual.columns, e.shiftKey);
          return;
        }
        if (e.key === "Enter" && focus && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          actions.onOpen(focus);
          return;
        }
        if (e.key === "Delete") remove(selectedItems);
        if (e.key === "a" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          setSelected(new Set(shown.map((i) => i.id)));
        }
      }}
    >
      <aside className="models-sidebar">
        <button
          type="button"
          className={`kind-item folder-item ${view.kind === "generated" ? "active" : ""} ${dropTarget === "__generated__" ? "drop-target" : ""}`}
          title={`Generated images (${outputTop}) · Drop images here to move them to ${outputTop}`}
          onClick={() => selectView({ kind: "generated" })}
          {...(gallery.available ? dropProps(outputTop, "__generated__") : {})}
        >
          <span>Generated Images</span>
          <span className="count">{generatedItems.length}</span>
        </button>
        {gallery.available && (
          <button
            type="button"
            className={`kind-item ${view.kind === "favorites" ? "active" : ""}`}
            onClick={() => selectView({ kind: "favorites" })}
          >
            <span>Favorite Images</span>
            <span className="count">{favoriteCount}</span>
          </button>
        )}
        <button
          type="button"
          className={`kind-item ${view.kind === "all" ? "active" : ""}`}
          onClick={() => selectView({ kind: "all" })}
        >
          <span>All Images</span>
          <span className="count">{items.length}</span>
        </button>

        {gallery.available && gallery.dir && (
          <>
            <div className="sidebar-divider" />
            <div className="sidebar-folders" onContextMenu={openFoldersAreaMenu}>
              <div className="sidebar-heading">
                <span>Folders</span>
              </div>
              {displayedFolders.map((f) => {
                const depth = f.split("/").length - 1;
                const isRenaming = renamingFolder === f;
                return (
                  <div key={`folder:${f}`} className="sidebar-folder-group">
                    {isRenaming ? (
                      <NewFolderInput
                        initialValue={f.split("/").pop() ?? f}
                        placeholder="Folder name"
                        style={{ marginLeft: 14 + depth * 12 }}
                        onCreate={(name) => commitRenameFolder(f, name)}
                        onCancel={() => setRenamingFolder(null)}
                      />
                    ) : (
                      <button
                        type="button"
                        className={`kind-item folder-item ${view.kind === "folder" && view.folder === f ? "active" : ""} ${dropTarget === f ? "drop-target" : ""}`}
                        style={{ paddingLeft: 14 + depth * 12 }}
                        title={`${rootName}/${f} · Drop images here to move them`}
                        onClick={() => selectView({ kind: "folder", folder: f })}
                        onContextMenu={(e) => openFolderMenu(f, e)}
                        {...dropProps(f)}
                      >
                        <span className="folder-name">
                          <Icon name="folder" size={13} />
                          {f.split("/").pop()}
                        </span>
                        <span className="count">{folderCounts.get(f) ?? 0}</span>
                      </button>
                    )}
                    {addingFolder === f && (
                      <NewFolderInput
                        placeholder="Subfolder name"
                        style={{ marginLeft: 26 + depth * 12 }}
                        onCreate={(name) => createFolder(`${f}/${name}`)}
                        onCancel={() => setAddingFolder(null)}
                      />
                    )}
                  </div>
                );
              })}
              {addingFolder === "" && (
                <NewFolderInput
                  placeholder="Folder name"
                  style={{ marginLeft: 14 }}
                  onCreate={createFolder}
                  onCancel={() => setAddingFolder(null)}
                />
              )}
            </div>
          </>
        )}
      </aside>

      <section className="models-main" ref={scrollRef}>
        <div className="models-toolbar">
          <div className="search-box">
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder="Search prompt, model, seed, file name..."
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select className="text-input" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">All images</option>
            <optgroup label="Information">
              {(Object.keys(SOURCE_LABELS) as GallerySource[]).map((s) => (
                <option key={`source:${s}`} value={`source:${s}`}>
                  {SOURCE_LABELS[s]}
                </option>
              ))}
            </optgroup>
            {models.length > 0 && (
              <optgroup label="Model">
                {models.map((m) => (
                  <option key={`model:${m}`} value={`model:${m}`}>
                    {m}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <select className="text-input" value={sort} onChange={(e) => setSort(e.target.value as ImageSort)}>
            <optgroup label="Date">
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </optgroup>
            <optgroup label="File size">
              <option value="size-desc">Size: largest first</option>
              <option value="size-asc">Size: smallest first</option>
            </optgroup>
            <optgroup label="Steps">
              <option value="steps-desc">Steps: highest first</option>
              <option value="steps-asc">Steps: lowest first</option>
            </optgroup>
            <optgroup label="CFG">
              <option value="cfg-desc">CFG: highest first</option>
              <option value="cfg-asc">CFG: lowest first</option>
            </optgroup>
          </select>
          <IconButton
            icon="restore"
            className="filter-reset-button"
            size={14}
            title="Reset filter and sort"
            disabled={isDefaultFilterSort}
            onClick={resetFilterAndSort}
          />
          <span className="spacer" />
          {selectedItems.length > 1 && <span className="muted small">{selectedItems.length} selected</span>}
          {gallery.available && (
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={!selectedItems.some((i) => i.path)}
                title="Add the selected images to the favorites, or remove them when all are"
                onClick={() => favorite(selectedItems, !selectedItems.every((i) => i.favorite))}
              >
                {selectedItems.length > 0 && selectedItems.every((i) => i.favorite) ? "Unfavorite" : "Favorite"}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={!selectedItems.some((i) => i.path)}
                title="Rename the selected images with the file name format (in their folders)"
                onClick={() => onRename(selectedItems)}
              >
                Rename
              </button>
            </>
          )}
          <button
            type="button"
            className="secondary-button"
            disabled={selectedItems.length === 0}
            title="Move the selected images to the recycle bin (Delete key)"
            onClick={() => remove(selectedItems)}
          >
            Delete{selectedItems.length > 1 ? ` (${selectedItems.length})` : ""}
          </button>
          <IconButton
            icon="repeat"
            title="Rescan the output folder"
            disabled={gallery.loading}
            onClick={() => void refresh(true)}
          />
          {gallery.available && (
            <IconButton icon="settings" title="Output folder and file names" onClick={() => setShowSettings((v) => !v)} />
          )}
        </div>

        {showSettings && (
          <NameSettings
            gallery={gallery}
            onClose={() => setShowSettings(false)}
            notify={notify}
            onRestartBackend={onRestartBackend}
          />
        )}

        {gallery.error && <div className="models-empty small">Could not read the output folder: {gallery.error}</div>}
        {!gallery.available && (
          <div className="models-empty small">
            Images are saved to disk only in the desktop app. This list holds this session's images.
          </div>
        )}

        {shown.length === 0 ? (
          <div className="models-empty">{items.length ? "No images match" : "No images yet"}</div>
        ) : (
          <div
            ref={gridAreaRef}
            className={`image-grid-area ${selecting ? "selecting" : ""}`}
            onMouseDown={startMarquee}
          >
            <div ref={virtualGridRef} className="virtual-grid-shell" style={{ height: virtual.totalHeight }}>
              <div
                className="model-grid image-grid-view"
                style={{
                  transform: `translateY(${virtual.offsetTop}px)`,
                  gridTemplateColumns: `repeat(${virtual.columns}, minmax(0, 1fr))`,
                  gridAutoRows: `${virtual.cardHeight}px`,
                }}
              >
                {shown.slice(virtual.startIndex, virtual.endIndex).map((item) => (
                  <button
                    key={item.id}
                    data-item-id={item.id}
                    type="button"
                    className={`model-card ${selected.has(item.id) ? "selected" : ""}`}
                    onClick={(e) => click(item, e)}
                    onDoubleClick={() => actions.onOpen(item)}
                    onContextMenu={(e) => openMenu(item, e)}
                    draggable={!!item.path}
                    onDragStart={(e) => {
                      // The selection when the image is in it, otherwise this image
                      const group = selected.has(item.id) ? selectedItems : [item];
                      if (!selected.has(item.id)) {
                        setSelected(new Set([item.id]));
                        setFocusId(item.id);
                        anchor.current = item.id;
                      }
                      const paths = group.flatMap((i) => (i.path ? [i.path] : []));
                      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => setDropTarget(null)}
                    title={item.prompt || item.path || ""}
                  >
                    <GalleryThumb item={item} className="fixed" />
                    <div className="model-card-sub">
                      {item.favorite && <span className="favorite-star" title="Favorite">★</span>}
                      <span>{TIME_FORMAT.format(item.createdAt)}</span>
                      {item.seed !== null && <span>Seed {item.seed}</span>}
                      {!item.path && <span className="muted">not saved</span>}
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <div ref={selectionBoxRef} className="selection-box" style={{ display: "none" }} />
          </div>
        )}
      </section>

      <aside className="models-detail-panel">
        {focus ? (
          <Details
            item={focus}
            notify={notify}
            {...actions}
            onDelete={() => remove([focus])}
            onFavorite={(value) => favorite([focus], value)}
            onRename={gallery.available ? () => onRename([focus]) : undefined}
            onContextMenu={(e) => openMenu(focus, e)}
          />
        ) : (
          <div className="models-empty small">Select an image to see its parameters</div>
        )}
      </aside>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {confirm && (
        <ConfirmDialog
          title={confirm.kind === "deleteFolder" ? "Delete folder" : `Empty ${outputTop}`}
          message={
            confirm.kind === "deleteFolder"
              ? `Move "${confirm.folder}"${confirm.count > 0 ? ` and its ${confirm.count} ${confirm.count === 1 ? "image" : "images"}` : ""} to the recycle bin?`
              : `Move all ${confirm.count} ${confirm.count === 1 ? "image" : "images"} in "${outputTop}" to the recycle bin?`
          }
          detail="You can restore deleted files from the system recycle bin."
          confirmLabel={confirm.kind === "deleteFolder" ? "Delete folder" : "Empty folder"}
          onConfirm={executeConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
