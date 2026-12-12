import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { BackendInfo } from "../lib/backend";
import { KIND_LABELS, SAMPLERS, SCHEDULERS, STEP_MODULE_LABELS } from "../defaults";
import {
  checkFolderFormat,
  checkNameFormat,
  DEFAULT_FOLDER_FORMAT,
  DEFAULT_NAME_FORMAT,
  filterItems,
  FOLDER_VARIABLES,
  formatFileName,
  formatFolder,
  NAME_VARIABLES,
  type Gallery,
  type GalleryItem,
  type GallerySource,
} from "../lib/gallery";
import { formatSize } from "../lib/models";
import { GalleryThumb, revealImage } from "./Gallery";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";
import { imageMenuItems } from "./imageMenu";

const SOURCE_LABELS: Record<GallerySource, string> = {
  latentStudio: "Latent Studio",
  parameters: "Other tools (A1111 style)",
  comfyui: "ComfyUI graph only",
  none: "No information",
};

type Sort = "newest" | "oldest";

/** Drag data of images dragged from the grid: their paths in the output folder (JSON) */
const DRAG_TYPE = "application/x-latent-studio-images";

/** The folder of an image in the output folder ("" for the output folder itself); null for unsaved images */
function folderOf(item: GalleryItem): string | null {
  if (!item.path) return null;
  const at = item.path.lastIndexOf("/");
  return at < 0 ? "" : item.path.slice(0, at);
}

/** A new folder's name: typed in place, created on Enter */
function NewFolderInput({ onCreate, onCancel }: { onCreate: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  return (
    <input
      className="text-input new-folder-input"
      autoFocus
      value={name}
      placeholder="Folder name (a/b for a subfolder)"
      spellCheck={false}
      onChange={(e) => setName(e.target.value)}
      onBlur={onCancel}
      onKeyDown={(e) => {
        if (e.key === "Enter" && name.trim()) onCreate(name.trim());
        if (e.key === "Escape") onCancel();
      }}
    />
  );
}

interface Props {
  gallery: Gallery;
  onOpen: (item: GalleryItem) => void;
  onUseParameters: (item: GalleryItem) => void;
  onSendToImageToImage: (item: GalleryItem) => void;
  onDelete: (items: GalleryItem[]) => void;
  /** Renames saved images with the file name format */
  onRename: (items: GalleryItem[]) => void;
  notify: (kind: "info" | "warning" | "error", message: string) => void;
  /** Restarts ComfyUI started by this app (to use a new output folder) */
  onRestartBackend: () => Promise<void>;
}

/** The output folder: change it, or go back to the default */
function OutputSettings({
  gallery,
  notify,
  onRestartBackend,
}: {
  gallery: Gallery;
  notify: Props["notify"];
  onRestartBackend: Props["onRestartBackend"];
}) {
  const output = gallery.output;
  const [busy, setBusy] = useState(false);
  // The folder the app's running ComfyUI saves to, when that is not the output folder
  const [mounted, setMounted] = useState<string | null>(null);
  const checkMounted = (path: string) =>
    invoke<BackendInfo>("backend_info")
      .then((info) => setMounted(info.mountedOutputDir && info.mountedOutputDir !== path ? info.mountedOutputDir : null))
      .catch(() => setMounted(null));
  useEffect(() => {
    if (output) void checkMounted(output.path);
  }, [output]);

  const change = async (path: string | null) => {
    setBusy(true);
    try {
      const info = await gallery.setOutput(path);
      notify("info", `New images are saved to ${info.path}`);
      await checkMounted(info.path);
    } catch (e) {
      notify("error", String(e));
    } finally {
      setBusy(false);
    }
  };
  const choose = async () => {
    const dir = await open({ directory: true, defaultPath: output?.path });
    if (typeof dir === "string") await change(dir);
  };
  const restart = async () => {
    setBusy(true);
    try {
      await onRestartBackend();
      if (output) await checkMounted(output.path);
    } finally {
      setBusy(false);
    }
  };

  if (!output) return null;
  return (
    <>
      <div className="model-section-label">Output folder</div>
      <div className="name-format-row">
        <input className="text-input" value={output.path} readOnly title={output.path} />
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void choose()}>
          Change...
        </button>
        <button type="button" className="secondary-button" disabled={busy || output.isDefault} onClick={() => void change(null)}>
          Default
        </button>
      </div>
      <div className="muted small">
        ComfyUI saves new images here, and the gallery lists this folder. Images already saved stay in the old folder:
        move them yourself if you want them listed. Default: {output.defaultPath}
      </div>
      {mounted && (
        <div className="name-hint small error-text">
          ComfyUI started by this app still saves to {mounted} until it restarts.{" "}
          <button type="button" className="link-button small" disabled={busy} onClick={() => void restart()}>
            Restart ComfyUI
          </button>
        </div>
      )}
    </>
  );
}

function dayOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function label(options: { value: string; label: string }[], value: string) {
  return options.find((o) => o.value === value)?.label ?? value;
}

function copy(text: string, notify: Props["notify"]) {
  void navigator.clipboard.writeText(text).then(
    () => notify("info", "Copied"),
    () => notify("error", "Could not copy"),
  );
}

function Details({
  item,
  onFavorite,
  onContextMenu,
  ...props
}: Omit<Props, "gallery" | "onDelete" | "onRename" | "onRestartBackend"> & {
  item: GalleryItem;
  onDelete: () => void;
  onFavorite: (favorite: boolean) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const p = item.params;
  const r = item.recalled;
  const steps = p?.modules.filter((m) => m.enabled).map((m) => {
    if (m.type === "hiresFix") return `HiresFix ×${m.hiresFix.scale} (${m.hiresFix.steps} steps, denoise ${m.hiresFix.denoise})`;
    if (m.type === "upscaler") return `Upscaler ${m.upscaler.model} ×${m.upscaler.scale}`;
    if (m.type === "refiner") return `Refiner ${m.refiner.model} (switch at ${m.refiner.switchAt})`;
    return STEP_MODULE_LABELS[m.type];
  });
  const fields: [string, string | number | null | undefined][] = [
    ["Information", SOURCE_LABELS[item.source]],
    ["Kind", item.kind ? KIND_LABELS[item.kind] : null],
    ["Model", item.model || null],
    ["VAE", p ? p.vae || "From the model" : null],
    ["Sampler", p ? label(SAMPLERS, p.sampler) : r?.sampler ? label(SAMPLERS, r.sampler) : null],
    ["Scheduler", p ? label(SCHEDULERS, p.scheduler) : r?.scheduler ? label(SCHEDULERS, r.scheduler) : null],
    ["Steps", p?.steps ?? r?.steps],
    ["CFG", p?.cfg ?? r?.cfg],
    ["Seed", item.seed],
    ["Generation size", p ? `${p.width}×${p.height}` : r?.width ? `${r.width}×${r.height}` : null],
    ["Denoise", item.kind === "imageToImage" ? p?.denoise : r?.denoise],
    ["CLIP Skip", p?.clipSkip ?? r?.clipSkip],
    ["Input image", p?.inputImage?.name],
    ["Steps after sampling", steps?.length ? steps.join(", ") : null],
    ["Image size", `${item.width}×${item.height}`],
    ["File size", item.size !== null ? formatSize(item.size) : "Not saved (this session only)"],
    ["Created", new Date(item.createdAt).toLocaleString()],
    ["File", item.path],
  ];

  return (
    <div className="model-details">
      <a
        className="image-detail-preview"
        onClick={() => props.onOpen(item)}
        onContextMenu={onContextMenu}
        title="Open in Generate"
      >
        <img src={item.url} alt="" draggable={false} />
      </a>
      <div className="model-actions">
        <button
          type="button"
          className="primary-button"
          disabled={!item.params && !item.recalled}
          onClick={() => props.onUseParameters(item)}
        >
          Use parameters
        </button>
        <button type="button" className="secondary-button" onClick={() => props.onSendToImageToImage(item)}>
          Send to Image to Image
        </button>
        <button type="button" className="secondary-button" onClick={() => props.onOpen(item)}>
          Open in Generate
        </button>
        {item.path && (
          <button
            type="button"
            className={`secondary-button ${item.favorite ? "active" : ""}`}
            title={item.favorite ? "Remove from favorites" : "Add to favorites"}
            onClick={() => onFavorite(!item.favorite)}
          >
            {item.favorite ? "★ Favorite" : "☆ Favorite"}
          </button>
        )}
      </div>
      <dl className="model-fields">
        {fields
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {[
        ["Prompt", item.prompt],
        ["Negative prompt", item.negativePrompt],
      ].map(
        ([title, text]) =>
          text && (
            <div key={title} className="image-prompt">
              <div className="model-section-label">
                {item.source === "comfyui" ? `${title} (from the graph)` : title}
                <button type="button" className="link-button small" onClick={() => copy(text, props.notify)}>
                  Copy
                </button>
              </div>
              <div className="image-prompt-text">{text}</div>
            </div>
          ),
      )}
      <div className="model-links">
        {item.file && (
          <button type="button" className="link-button small" onClick={() => revealImage(item)}>
            Show in folder
          </button>
        )}
        <button type="button" className="link-button small danger" onClick={props.onDelete}>
          {item.path ? "Move to the recycle bin" : "Remove"}
        </button>
      </div>
    </div>
  );
}

/** The file name format of saved images */
function NameSettings({
  gallery,
  onClose,
  notify,
  onRestartBackend,
}: {
  gallery: Gallery;
  onClose: () => void;
  notify: Props["notify"];
  onRestartBackend: Props["onRestartBackend"];
}) {
  const [format, setFormat] = useState(gallery.settings.fileNameFormat);
  const [folder, setFolder] = useState(gallery.settings.folderFormat);
  const input = useRef<HTMLInputElement>(null);
  const problem = checkNameFormat(format) ?? checkFolderFormat(folder);
  const example = formatFileName(format, {
    seed: 124825529,
    modelHash: "b899d188a1",
    date: new Date(),
    prompt: "a cat in a garden, <lora:detail:0.5>",
    model: "SDXL/juggernautXL_v9.safetensors",
    width: 832,
    height: 1216,
  });

  // Where a clicked variable goes: the caret, remembered while the input is not focused
  const caret = useRef<number | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const remember = () => (caret.current = input.current?.selectionStart ?? null);
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    const at = pendingCaret.current;
    pendingCaret.current = null;
    input.current?.focus();
    input.current?.setSelectionRange(at, at);
    caret.current = at;
  }, [format]);

  const insert = (name: string) => {
    const at = Math.min(caret.current ?? format.length, format.length);
    setFormat(`${format.slice(0, at)}{${name}}${format.slice(at)}`);
    pendingCaret.current = at + name.length + 2;
  };

  const save = () =>
    void gallery
      .saveSettings({ fileNameFormat: format.trim(), folderFormat: folder.trim() })
      .then(() => {
        notify("info", "Saved the file name format");
        onClose();
      })
      .catch((e) => notify("error", String(e)));

  return (
    <div className="name-settings">
      <OutputSettings gallery={gallery} notify={notify} onRestartBackend={onRestartBackend} />
      <div className="model-section-label">File name of saved images</div>
      <div className="name-format-row">
        <input
          ref={input}
          className="text-input"
          value={format}
          spellCheck={false}
          onChange={(e) => {
            setFormat(e.target.value);
            caret.current = e.target.selectionStart;
          }}
          onSelect={remember}
          onKeyDown={(e) => e.key === "Enter" && !problem && save()}
        />
        <span className="muted small">.png</span>
      </div>
      <div className={`name-hint small ${problem ? "error-text" : "muted"}`}>
        {problem ?? `Example: ${example}.png (a number like -1 is added when the name is taken, e.g. images of one batch)`}
      </div>
      <table className="name-variables">
        <thead>
          <tr>
            <th>Variable</th>
            <th>Example</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {NAME_VARIABLES.map((v) => (
            <tr key={v.name} onClick={() => insert(v.name)} title="Click to insert">
              <td>
                <code>{`{${v.name}}`}</code>
              </td>
              <td>{v.example}</td>
              <td className="muted">{v.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="model-section-label">Folder for new images (in the output folder)</div>
      <div className="name-format-row">
        <input
          className="text-input"
          value={folder}
          spellCheck={false}
          onChange={(e) => setFolder(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !problem && save()}
        />
      </div>
      <div className="muted small">
        Variables: {FOLDER_VARIABLES.map((v) => `{${v.name}}`).join(" ")}; separate folders with /, e.g. Output/{"{date}"} for a folder per day. Example:{" "}
        {formatFolder(folder, new Date())}/
      </div>
      <div className="muted small">
        The formats apply to new images. To rename saved images, select them and use Rename.
      </div>
      <div className="model-actions">
        <button type="button" className="primary-button" disabled={!!problem} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            setFormat(DEFAULT_NAME_FORMAT);
            setFolder(DEFAULT_FOLDER_FORMAT);
          }}
        >
          Default
        </button>
        <button type="button" className="secondary-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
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
