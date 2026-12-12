import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { filterItems, type GalleryItem, type GallerySource } from "../lib/gallery";
import { GalleryThumb } from "./Gallery";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";
import { imageMenuItems } from "./imageMenu";
import { Details, SOURCE_LABELS } from "./imageBrowser/Details";
import { NewFolderInput } from "./imageBrowser/NewFolderInput";
import { NameSettings } from "./imageBrowser/Settings";
import type { ImageBrowserProps as Props } from "./imageBrowser/types";

type Sort = "newest" | "oldest";

/** Drag data of images dragged from the grid: their paths in the output folder (JSON) */
const DRAG_TYPE = "application/x-latent-studio-images";

/** The folder of an image in the output folder ("" for the output folder itself); null for unsaved images */
function folderOf(item: GalleryItem): string | null {
  if (!item.path) return null;
  const at = item.path.lastIndexOf("/");
  return at < 0 ? "" : item.path.slice(0, at);
}

function dayOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** All generated images: the output folder, grouped by day */
export function ImageBrowser({ gallery, onDelete, onRename, notify, onRestartBackend, ...actions }: Props) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<GallerySource | "all">("all");
  const [day, setDay] = useState<string | null>(null);
  /** Images directly in this folder ("" for the output folder itself) */
  const [folder, setFolder] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [addingFolder, setAddingFolder] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("newest");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const anchor = useRef<string | null>(null);
  const { items, refresh } = gallery;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const days = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(dayOf(item.createdAt), (counts.get(dayOf(item.createdAt)) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [items]);

  const shown = useMemo(() => {
    const list = filterItems(items, query, source, favoritesOnly).filter(
      (i) => (day === null || dayOf(i.createdAt) === day) && (folder === null || folderOf(i) === folder),
    );
    return sort === "oldest" ? list.slice().reverse() : list;
  }, [items, query, source, day, folder, sort, favoritesOnly]);
  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const f = folderOf(item);
      if (f !== null) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    return counts;
  }, [items]);
  const rootName = gallery.dir?.split(/[\\/]/).filter(Boolean).pop() ?? "Output folder";
  /** Shows one place in the list: all images, the favorites, a folder or a day */
  const show = (place: { favorites?: boolean; folder?: string; day?: string }) => {
    setFavoritesOnly(!!place.favorites);
    setFolder(place.folder ?? null);
    setDay(place.day ?? null);
  };

  const moveTo = (paths: string[], target: string) => {
    const list = items.filter((i) => i.path && paths.includes(i.path));
    void gallery
      .move(list, target)
      .then((n) => {
        if (n > 0) notify("info", `Moved ${n === 1 ? "1 image" : `${n} images`} to ${target || rootName}`);
        setSelected(new Set());
        setFocusId(null);
      })
      .catch((e) => notify("error", String(e)));
  };
  /** Drop target props of a folder in the sidebar */
  const dropProps = (target: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(target);
    },
    onDragLeave: () => setDropTarget((t) => (t === target ? null : t)),
    onDrop: (e: React.DragEvent) => {
      const data = e.dataTransfer.getData(DRAG_TYPE);
      setDropTarget(null);
      if (!data) return;
      e.preventDefault();
      moveTo(JSON.parse(data) as string[], target);
    },
  });
  const createFolder = (name: string) => {
    setAddingFolder(false);
    void gallery
      .createFolder(name)
      .then((created) => notify("info", `Created the folder ${created}`))
      .catch((e) => notify("error", String(e)));
  };
  const favoriteCount = useMemo(() => items.filter((i) => i.favorite).length, [items]);
  const favorite = (list: GalleryItem[], value: boolean) =>
    void gallery.setFavorite(list, value).catch((e) => notify("error", String(e)));

  // Drop selections that are no longer there
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id));
    setSelected((s) => (Array.from(s).every((id) => ids.has(id)) ? s : new Set(Array.from(s).filter((id) => ids.has(id)))));
  }, [items]);

  const focus = items.find((i) => i.id === focusId) ?? null;
  const selectedItems = items.filter((i) => selected.has(i.id));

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
    if (focus && list.some((i) => i.id === focus.id)) setFocusId(null);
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

  return (
    <div
      className="models-view images-view"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Delete" && !(e.target instanceof HTMLInputElement)) remove(selectedItems);
        if (e.key === "a" && (e.ctrlKey || e.metaKey) && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          setSelected(new Set(shown.map((i) => i.id)));
        }
      }}
    >
      <aside className="models-sidebar">
        <button
          type="button"
          className={`kind-item ${day === null && folder === null && !favoritesOnly ? "active" : ""}`}
          onClick={() => show({})}
        >
          <span>All images</span>
          <span className="count">{items.length}</span>
        </button>
        {gallery.available && (
          <button
            type="button"
            className={`kind-item ${favoritesOnly ? "active" : ""}`}
            onClick={() => show({ favorites: true })}
          >
            <span>★ Favorites</span>
            <span className="count">{favoriteCount}</span>
          </button>
        )}
        {gallery.available && gallery.dir && (
          <>
            <div className="sidebar-heading">
              <span>Folders</span>
              <IconButton icon="plus" title="New folder" size={14} onClick={() => setAddingFolder(true)} />
            </div>
            {["", ...gallery.folders].map((f) => {
              const depth = f ? f.split("/").length : 0;
              return (
                <button
                  key={`folder:${f}`}
                  type="button"
                  className={`kind-item folder-item ${folder === f ? "active" : ""} ${dropTarget === f ? "drop-target" : ""}`}
                  style={{ paddingLeft: 10 + depth * 12 }}
                  title={f ? `${rootName}/${f} · Drop images here to move them` : `${gallery.dir} · Drop images here to move them`}
                  onClick={() => show({ folder: f })}
                  {...dropProps(f)}
                >
                  <span className="folder-name">
                    <Icon name="folder" size={13} />
                    {f ? f.split("/").pop() : rootName}
                  </span>
                  <span className="count">{folderCounts.get(f) ?? 0}</span>
                </button>
              );
            })}
            {addingFolder && <NewFolderInput onCreate={createFolder} onCancel={() => setAddingFolder(false)} />}
            <div className="sidebar-heading">
              <span>Dates</span>
            </div>
          </>
        )}
        {days.map(([d, count]) => (
          <button
            key={d}
            type="button"
            className={`kind-item ${day === d ? "active" : ""}`}
            onClick={() => show({ day: d })}
          >
            <span>{d}</span>
            <span className="count">{count}</span>
          </button>
        ))}
        {gallery.available && (
          <div className="models-folder" title={gallery.dir ?? ""}>
            <div className="model-section-label">Output folder</div>
            <div className="folder-path">{gallery.dir}</div>
            <button type="button" className="link-button small" onClick={() => void invoke("backend_open_output").catch((e) => notify("error", String(e)))}>
              Open
            </button>
          </div>
        )}
      </aside>

      <section className="models-main">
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
          <select className="text-input" value={source} onChange={(e) => setSource(e.target.value as GallerySource | "all")}>
            <option value="all">All images</option>
            {(Object.keys(SOURCE_LABELS) as GallerySource[]).map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABELS[s]}
              </option>
            ))}
          </select>
          <select className="text-input" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
          <span className="spacer" />
          {selected.size > 1 && <span className="muted small">{selected.size} selected</span>}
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
            onClick={() => void refresh()}
          />
          {gallery.available && (
            <IconButton icon="settings" title="Output folder and file names" onClick={() => setShowSettings((v) => !v)} />
          )}
        </div>

        {showSettings && <NameSettings
            gallery={gallery}
            onClose={() => setShowSettings(false)}
            notify={notify}
            onRestartBackend={onRestartBackend}
          />}

        {gallery.error && <div className="models-empty small">Could not read the output folder: {gallery.error}</div>}
        {!gallery.available && (
          <div className="models-empty small">
            Images are saved to disk only in the desktop app. This list holds this session's images.
          </div>
        )}

        {shown.length === 0 ? (
          <div className="models-empty">{items.length ? "No images match" : "No images yet"}</div>
        ) : (
          <div className="model-grid image-grid-view">
            {shown.map((item) => (
              <button
                key={item.id}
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
                  <span>{new Date(item.createdAt).toLocaleTimeString()}</span>
                  {item.seed !== null && <span>Seed {item.seed}</span>}
                  {!item.path && <span className="muted">not saved</span>}
                </div>
              </button>
            ))}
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
            onContextMenu={(e) => openMenu(focus, e)}
          />
        ) : (
          <div className="models-empty small">Select an image to see its parameters</div>
        )}
      </aside>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
