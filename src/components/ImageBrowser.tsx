import { useEffect, useMemo, useRef, useState } from "react";
import { filterItems, formatFolder, type GalleryItem, type GallerySource } from "../lib/gallery";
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

type Sort = "newest" | "oldest";

type ImageView =
  | { kind: "generated" }
  | { kind: "favorites" }
  | { kind: "all" }
  | { kind: "folder"; folder: string }
  | { kind: "day"; day: string };

type ConfirmAction =
  | { kind: "deleteFolder"; folder: string; count: number }
  | { kind: "emptyOutput"; count: number };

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

/** Images browser: Generated Images (Output) by default, Favorites, All Images, and Folders */
export function ImageBrowser({ gallery, onDelete, onRename, notify, onRestartBackend, ...actions }: Props) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<GallerySource | "all">("all");
  const [view, setView] = useState<ImageView>({ kind: "generated" });
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  /** Parent folder path when creating a new folder ("" = root Image folder), or null */
  const [addingFolder, setAddingFolder] = useState<string | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [showDates, setShowDates] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const [sort, setSort] = useState<Sort>("newest");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [marquee, setMarquee] = useState<{ startX: number; startY: number; x: number; y: number } | null>(null);
  const anchor = useRef<string | null>(null);
  const gridAreaRef = useRef<HTMLDivElement>(null);
  const { items, refresh } = gallery;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const outputTop = useMemo(
    () => formatFolder(gallery.settings.folderFormat, new Date()).split("/")[0],
    [gallery.settings.folderFormat],
  );

  const generatedItems = useMemo(
    () => items.filter((i) => !i.path || i.path.startsWith(`${outputTop}/`)),
    [items, outputTop],
  );

  const days = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(dayOf(item.createdAt), (counts.get(dayOf(item.createdAt)) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [items]);

  const shown = useMemo(() => {
    const favoritesOnly = view.kind === "favorites";
    const list = filterItems(items, query, source, favoritesOnly).filter((i) => {
      if (view.kind === "generated") return !i.path || i.path.startsWith(`${outputTop}/`);
      if (view.kind === "folder") return folderOf(i) === view.folder;
      if (view.kind === "day") return dayOf(i.createdAt) === view.day;
      return true;
    });
    return sort === "oldest" ? list.slice().reverse() : list;
  }, [items, query, source, view, sort, outputTop]);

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
    const list = items.filter((i) => i.path && paths.includes(i.path));
    if (list.length === 0) return;
    try {
      if (target && !gallery.folders.includes(target)) {
        await gallery.createFolder(target);
      }
      const n = await gallery.move(list, target);
      if (n > 0) notify("info", `Moved ${n === 1 ? "1 image" : `${n} images`} to ${target || rootName}`);
      setSelected(new Set());
      setFocusId(null);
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
    const ids = new Set(items.map((i) => i.id));
    setSelected((s) => (Array.from(s).every((id) => ids.has(id)) ? s : new Set(Array.from(s).filter((id) => ids.has(id)))));
  }, [items]);

  const focus = items.find((i) => i.id === focusId) ?? null;
  const selectedItems = items.filter((i) => selected.has(i.id));

  const startMarquee = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".model-card")) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const additive = e.ctrlKey || e.metaKey;
    const base = additive ? new Set(selected) : new Set<string>();
    let moved = false;

    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      moved = true;
      ev.preventDefault();
      setMarquee({ startX, startY, x: ev.clientX, y: ev.clientY });
      const left = Math.min(startX, ev.clientX);
      const right = Math.max(startX, ev.clientX);
      const top = Math.min(startY, ev.clientY);
      const bottom = Math.max(startY, ev.clientY);
      const next = new Set(base);
      let lastHit: string | null = null;
      const cards = gridAreaRef.current?.querySelectorAll<HTMLElement>("[data-item-id]") ?? [];
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (rect.right >= left && rect.left <= right && rect.bottom >= top && rect.top <= bottom) {
          const id = card.dataset.itemId;
          if (id) {
            next.add(id);
            lastHit = id;
          }
        }
      }
      setSelected(next);
      if (lastHit) {
        anchor.current = lastHit;
        setFocusId(lastHit);
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setMarquee(null);
      if (!moved && !additive) {
        setSelected(new Set());
        setFocusId(null);
      }
    };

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
          className={`kind-item folder-item ${view.kind === "generated" ? "active" : ""} ${dropTarget === "__generated__" ? "drop-target" : ""}`}
          title={`Generated images (${outputTop}) · Drop images here to move them to ${outputTop}`}
          onClick={() => setView({ kind: "generated" })}
          {...(gallery.available ? dropProps(outputTop, "__generated__") : {})}
        >
          <span>Generated Images</span>
          <span className="count">{generatedItems.length}</span>
        </button>
        {gallery.available && (
          <button
            type="button"
            className={`kind-item ${view.kind === "favorites" ? "active" : ""}`}
            onClick={() => setView({ kind: "favorites" })}
          >
            <span>★ Favorites</span>
            <span className="count">{favoriteCount}</span>
          </button>
        )}
        <button
          type="button"
          className={`kind-item ${view.kind === "all" ? "active" : ""}`}
          onClick={() => setView({ kind: "all" })}
        >
          <span>All Images</span>
          <span className="count">{items.length}</span>
        </button>

        {gallery.available && gallery.dir && (
          <>
            <div className="sidebar-divider" />
            <div className="sidebar-heading">
              <span>Folders</span>
              <IconButton icon="plus" title="New folder" size={14} onClick={() => setAddingFolder("")} />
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
                      onClick={() => setView({ kind: "folder", folder: f })}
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
            {addingFolder === "" && <NewFolderInput onCreate={createFolder} onCancel={() => setAddingFolder(null)} />}
          </>
        )}

        {days.length > 0 && (
          <>
            <div className="sidebar-divider" />
            <button
              type="button"
              className="sidebar-heading sidebar-heading-button"
              onClick={() => setShowDates((v) => !v)}
            >
              <span>Dates</span>
              <span>{showDates ? "▾" : "▸"}</span>
            </button>
            {showDates &&
              days.map(([d, count]) => (
                <button
                  key={d}
                  type="button"
                  className={`kind-item ${view.kind === "day" && view.day === d ? "active" : ""}`}
                  onClick={() => setView({ kind: "day", day: d })}
                >
                  <span>{d}</span>
                  <span className="count">{count}</span>
                </button>
              ))}
          </>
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
            className={`image-grid-area ${marquee ? "selecting" : ""}`}
            onMouseDown={startMarquee}
          >
            <div className="model-grid image-grid-view">
              {shown.map((item) => (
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
                    <span>{new Date(item.createdAt).toLocaleTimeString()}</span>
                    {item.seed !== null && <span>Seed {item.seed}</span>}
                    {!item.path && <span className="muted">not saved</span>}
                  </div>
                </button>
              ))}
            </div>
            {marquee && (
              <div
                className="selection-box"
                style={{
                  left: Math.min(marquee.startX, marquee.x),
                  top: Math.min(marquee.startY, marquee.y),
                  width: Math.abs(marquee.x - marquee.startX),
                  height: Math.abs(marquee.y - marquee.startY),
                }}
              />
            )}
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
