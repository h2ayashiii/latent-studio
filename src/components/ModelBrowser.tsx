import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  DEFAULT_MODELS_FILTER,
  DEFAULT_MODELS_SORT,
  loadModelsFilter,
  loadModelsSort,
  saveModelsFilter,
  saveModelsSort,
} from "../lib/browserPrefs";
import {
  baseModels,
  filterModels,
  formatSize,
  kindCounts,
  kindLabel,
  loadThumbnail,
  modelTitle,
  peekThumbnail,
  sortModels,
  useModelsProgress,
  triggerWords,
  type InfoFilter,
  type JobSummary,
  type ModelEntry,
  type Models,
  type ModelSettings,
  type ModelSort,
} from "../lib/models";
import { observeOnceVisible } from "../lib/observeVisible";
import { useVirtualGrid } from "../lib/useVirtualGrid";
import { ConfirmDialog } from "./ConfirmDialog";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";
import { modelMenuItems, modelUses, type ModelUse } from "./modelMenu";
import { RenameDialog } from "./RenameDialog";

export type { ModelUse };

/** Fixed card height for 3:4 thumbnail + padding/border + title + metadata line */
const modelCardHeight = (cardWidth: number) => Math.ceil((cardWidth - 14) * (4 / 3) + 68);

interface Props {
  models: Models;
  /** Kind to show when the view opens, e.g. checkpoints from the Model search button */
  kindRequest: { kind: string | null; at: number };
  onUse: (entry: ModelEntry, use: ModelUse) => void;
  /** Settings, where the models folder is chosen */
  onOpenSettings: () => void;
  notify: (kind: "error" | "warning" | "info", message: string) => void;
}

const INFO_FILTERS: Record<InfoFilter, string> = {
  all: "All",
  withInfo: "With info",
  withoutInfo: "Without info",
};

const SOURCE_LABELS: Record<string, string> = {
  civitai: "Civitai",
  stabilityMatrix: "Stability Matrix (.cm-info.json)",
  civitaiInfo: ".civitai.info file",
};

function summaryText(summary: JobSummary) {
  const parts = [];
  if (summary.found) parts.push(`${summary.found} found on Civitai`);
  if (summary.notFound) parts.push(`${summary.notFound} not on Civitai`);
  if (summary.hashed) parts.push(`${summary.hashed} hashed`);
  if (summary.cancelled) parts.push("cancelled");
  return parts.join(", ") || "Nothing to do";
}

/** Plain text of Civitai's HTML description; nothing of it is run or rendered as HTML */
function plainText(html: string) {
  const doc = new DOMParser().parseFromString(html.replace(/<\/(p|li|h\d)>|<br\s*\/?>/gi, "\n"), "text/html");
  for (const el of doc.querySelectorAll("script, style")) el.remove();
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function Thumbnail({ entry, large }: { entry: ModelEntry; large?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const revision = entry.previewModified ?? entry.modified;
  const [src, setSrc] = useState<string | null>(() => (entry.hasThumbnail ? peekThumbnail(entry.path, revision) : null));

  useEffect(() => {
    if (!entry.hasThumbnail) {
      setSrc(null);
      return;
    }
    const cached = peekThumbnail(entry.path, revision);
    if (cached) {
      setSrc(cached);
      return;
    }
    setSrc(null);
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const stop = observeOnceVisible(el, () => {
      void loadThumbnail(entry.path, revision).then((url) => !cancelled && setSrc(url));
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [entry.path, entry.hasThumbnail, revision]);

  return (
    <div className={`model-thumb ${large ? "large" : ""}`} ref={ref}>
      {src ? <img src={src} alt="" draggable={false} /> : <Icon name="file" size={large ? 40 : 28} />}
    </div>
  );
}

function SettingsPanel({
  models,
  modelsDir,
  onChangeFolder,
  onClose,
  notify,
}: {
  models: Models;
  modelsDir: string | null;
  /** Opens the app settings, where the models folder is changed (ComfyUI may need a restart) */
  onChangeFolder: () => void;
  onClose: () => void;
  notify: Props["notify"];
}) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  useEffect(() => {
    let cancelled = false;
    void models
      .settings()
      .then((s) => {
        if (!cancelled) setSettings(s);
      })
      .catch((e) => {
        if (!cancelled) notify("error", String(e));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!settings) return null;
  return (
    <div className="model-settings">
      <label htmlFor="models-folder">Models folder</label>
      <div className="name-format-row">
        <input id="models-folder" className="text-input" value={modelsDir ?? ""} readOnly title={modelsDir ?? ""} />
        <button type="button" className="secondary-button" onClick={onChangeFolder}>
          Change...
        </button>
      </div>
      <label htmlFor="civitai-key">Civitai API key (optional)</label>
      <input
        id="civitai-key"
        className="text-input"
        type="password"
        value={settings.civitaiApiKey ?? ""}
        placeholder="Only for models that need a Civitai login"
        onChange={(e) => setSettings({ ...settings, civitaiApiKey: e.target.value || null })}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={settings.showNsfwPreviews}
          onChange={(e) => setSettings({ ...settings, showNsfwPreviews: e.target.checked })}
        />
        Use NSFW preview images from Civitai
      </label>
      <div className="dialog-row">
        <button
          type="button"
          className="primary-button"
          onClick={() => void models.saveSettings(settings).then(onClose).catch((e) => notify("error", String(e)))}
        >
          Save
        </button>
        <button type="button" className="secondary-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Name, trigger words and notes the user keeps for a model */
function UserInfoEditor({
  entry,
  models,
  onClose,
  notify,
}: {
  entry: ModelEntry;
  models: Models;
  onClose: () => void;
  notify: Props["notify"];
}) {
  const [title, setTitle] = useState(entry.user?.title ?? "");
  const [words, setWords] = useState((entry.user?.trainedWords ?? entry.info?.trainedWords ?? []).join(", "));
  const [notes, setNotes] = useState(entry.user?.notes ?? "");
  const save = (clear = false) =>
    void models
      .saveUserInfo(
        entry.path,
        clear
          ? { title: null, trainedWords: null, notes: null }
          : {
              title: title.trim() || null,
              trainedWords: (() => {
                const list = words.split(",").map((w) => w.trim()).filter(Boolean);
                // Same as Civitai's: keep following Civitai
                const civitai = entry.info?.trainedWords ?? [];
                return list.length === 0 || list.join("\n") === civitai.join("\n") ? null : list;
              })(),
              notes: notes.trim() || null,
            },
      )
      .then(() => {
        notify("info", clear ? "Cleared your notes on the model" : "Saved");
        onClose();
      })
      .catch((e) => notify("error", String(e)));

  return (
    <div className="name-settings model-user-editor">
      <label className="field-label">Name (shown instead of the file or Civitai name)</label>
      <input className="text-input" value={title} placeholder={entry.info?.modelName ?? entry.fileName} onChange={(e) => setTitle(e.target.value)} />
      <label className="field-label">Trigger words (comma separated)</label>
      <input className="text-input" value={words} onChange={(e) => setWords(e.target.value)} />
      <label className="field-label">Notes</label>
      <textarea className="text-input small-textarea" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <div className="muted small">Kept in the app's data folder; the model folder is not changed.</div>
      <div className="model-actions">
        <button type="button" className="primary-button" onClick={() => save()}>
          Save
        </button>
        {entry.user && (
          <button type="button" className="secondary-button" onClick={() => save(true)}>
            Clear
          </button>
        )}
        <button type="button" className="secondary-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function splitFileName(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { stem: fileName, ext: "" };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

function Details({
  entry,
  models,
  editing,
  onSetEditing,
  onUse,
  onRename,
  onDelete,
  onContextMenu,
  run,
  notify,
}: {
  entry: ModelEntry;
  models: Models;
  editing: boolean;
  onSetEditing: (v: boolean) => void;
  onUse: Props["onUse"];
  onRename: () => void;
  onDelete: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  run: (job: () => Promise<JobSummary>) => void;
  notify: Props["notify"];
}) {
  const info = entry.info;
  const words = triggerWords(entry);
  const description = useMemo(() => (info?.description ? plainText(info.description) : ""), [info?.description]);
  const [showDescription, setShowDescription] = useState(false);
  const uses = modelUses(entry);

  const rows: [string, string | null | undefined][] = [
    ["File", entry.comfyName],
    ["Kind", kindLabel(entry.kind)],
    ["Size", formatSize(entry.size)],
    ["Modified", new Date(entry.modified * 1000).toLocaleString()],
    ["Version", info?.versionName],
    ["Base model", info?.baseModel],
    ["Type", info?.modelType],
    ["Author", info?.author],
    ["Info from", info ? SOURCE_LABELS[info.source] : entry.civitai === "notFound" ? "Not found on Civitai" : null],
    ["AutoV2", entry.autoV2],
  ];

  return (
    <div className="model-details">
      <div onContextMenu={onContextMenu}>
        <Thumbnail entry={entry} large />
      </div>
      <div className="model-details-title">{modelTitle(entry)}</div>
      {editing && <UserInfoEditor entry={entry} models={models} onClose={() => onSetEditing(false)} notify={notify} />}
      {entry.user?.notes && !editing && <div className="model-notes">{entry.user.notes}</div>}
      <dl className="model-fields">
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        {entry.sha256 && (
          <div>
            <dt>SHA256</dt>
            <dd
              className="hash"
              title="Click to copy"
              onClick={() => void navigator.clipboard?.writeText(entry.sha256!).catch((e) => notify("error", String(e)))}
            >
              {entry.sha256}
            </dd>
          </div>
        )}
      </dl>
      {words.length > 0 && (
        <div className="model-words">
          <div className="model-section-label">
            Trigger words (click to copy){entry.user?.trainedWords ? " · yours" : ""}
          </div>
          {words.map((word) => (
            <button
              key={word}
              type="button"
              className="word-chip"
              onClick={() => void navigator.clipboard?.writeText(word).catch((e) => notify("error", String(e)))}
            >
              {word}
            </button>
          ))}
        </div>
      )}
      {!!info?.tags.length && (
        <div className="model-words">
          <div className="model-section-label">Tags</div>
          {info.tags.map((tag) => (
            <span key={tag} className="tag-chip">
              {tag}
            </span>
          ))}
        </div>
      )}
      {description && (
        <div className="model-description">
          <button type="button" className="link-button small" onClick={() => setShowDescription((v) => !v)}>
            {showDescription ? "Hide description" : "Show description"}
          </button>
          {showDescription && <p>{description}</p>}
        </div>
      )}
      <div className="detail-actions-section">
        <div className="model-actions">
          {uses.map(([use, label]) => (
            <button key={use} type="button" className="primary-button" onClick={() => onUse(entry, use)}>
              {label}
            </button>
          ))}
          <button
            type="button"
            className="secondary-button"
            disabled={models.busy}
            onClick={() => run(() => models.fetchCivitai([entry.path], entry.civitai !== null))}
          >
            {entry.civitai ? "Refresh from Civitai" : "Get info from Civitai"}
          </button>
          {!entry.sha256 && (
            <button
              type="button"
              className="secondary-button"
              disabled={models.busy}
              onClick={() => run(() => models.hash([entry.path]))}
            >
              Compute hash
            </button>
          )}
          <button type="button" className="secondary-button" onClick={() => onSetEditing(!editing)}>
            Edit info
          </button>
          {info?.url && (
            <button
              type="button"
              className="secondary-button"
              title={`Open ${info.url} in the browser`}
              onClick={() => openUrl(info.url!).catch((e) => notify("error", `Could not open the page: ${String(e)}`))}
            >
              Civitai ↗
            </button>
          )}
          <button
            type="button"
            className="secondary-button"
            onClick={() => revealItemInDir(entry.path).catch((e) => notify("error", `Could not show the file: ${String(e)}`))}
          >
            Show in folder
          </button>
          <button type="button" className="secondary-button" onClick={onRename}>
            Rename file
          </button>
          <button type="button" className="secondary-button danger" onClick={onDelete}>
            Move to the recycle bin
          </button>
        </div>
      </div>
    </div>
  );
}

/** Remembered while the app is running so switching tabs restores sidebar category and selected model */
const modelBrowserSession: {
  kind: string | null;
  selectedPath: string | null;
  query: string;
  scrollTop: number;
  lastKindRequestAt: number;
} = {
  kind: null,
  selectedPath: null,
  query: "",
  scrollTop: 0,
  lastKindRequestAt: 0,
};

/** Models in the models folder: search, information from Civitai, and use in the active project */
export function ModelBrowser({ models, kindRequest, onUse, onOpenSettings, notify }: Props) {
  const [kind, setKind] = useState<string | null>(() =>
    kindRequest.at > modelBrowserSession.lastKindRequestAt ? kindRequest.kind : modelBrowserSession.kind,
  );
  const [query, setQuery] = useState(() => modelBrowserSession.query);
  const deferredQuery = useDeferredValue(query);
  /** "all", "base:<baseModel>", "kind:<kind>", or "info:<withInfo|withoutInfo>" */
  const [filter, setFilter] = useState(loadModelsFilter);
  const [sort, setSort] = useState<ModelSort>(loadModelsSort);
  const [selectedPath, setSelectedPath] = useState<string | null>(() => modelBrowserSession.selectedPath);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [renaming, setRenaming] = useState<ModelEntry | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ModelEntry | null>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const virtualGridRef = useRef<HTMLDivElement>(null);
  const { list, refresh } = models;

  useEffect(() => {
    if (kindRequest.at > modelBrowserSession.lastKindRequestAt) {
      modelBrowserSession.lastKindRequestAt = kindRequest.at;
      setKind(kindRequest.kind);
      setFilter((f) => (f.startsWith("kind:") ? DEFAULT_MODELS_FILTER : f));
    }
  }, [kindRequest]);

  // Persist filter and sort across app restarts
  useEffect(() => {
    saveModelsFilter(filter);
  }, [filter]);
  useEffect(() => {
    saveModelsSort(sort);
  }, [sort]);

  // Keep sidebar category, selected model and search in memory across tab switches
  useEffect(() => {
    modelBrowserSession.kind = kind;
    modelBrowserSession.selectedPath = selectedPath;
    modelBrowserSession.query = query;
  }, [kind, selectedPath, query]);

  // Restore scroll position when returning to the Models tab and save it on leave
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (modelBrowserSession.scrollTop > 0) {
      el.scrollTop = modelBrowserSession.scrollTop;
    }
    return () => {
      modelBrowserSession.scrollTop = el.scrollTop;
    };
  }, []);

  const resetFilterAndSort = () => {
    setFilter(DEFAULT_MODELS_FILTER);
    setSort(DEFAULT_MODELS_SORT);
  };

  useEffect(() => {
    if (models.available && !list) refresh().catch((e) => notify("error", String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models.available]);

  const entries = list?.entries ?? [];
  const counts = useMemo(() => kindCounts(entries), [entries]);
  const bases = useMemo(() => baseModels(entries), [entries]);

  // Reset a base-model or kind filter if it is no longer present in the list
  useEffect(() => {
    if (entries.length === 0) return;
    if (filter.startsWith("base:") && !bases.includes(filter.slice("base:".length))) {
      setFilter("all");
    } else if (filter.startsWith("kind:") && !counts.some(([k]) => k === filter.slice("kind:".length))) {
      setFilter("all");
    }
  }, [filter, bases, counts, entries.length]);

  const selectKind = (next: string | null) => {
    setKind(next);
    if (filter.startsWith("kind:")) setFilter("all");
  };

  const selectFilter = (next: string) => {
    setFilter(next);
    if (next.startsWith("kind:")) setKind(null);
  };

  const shown = useMemo(() => {
    const baseModel = filter.startsWith("base:") ? filter.slice("base:".length) : null;
    const filterKind = filter.startsWith("kind:") ? filter.slice("kind:".length) : null;
    const info: InfoFilter = filter.startsWith("info:") ? (filter.slice("info:".length) as InfoFilter) : "all";
    const filtered = filterModels(entries, { kind: filterKind ?? kind, query: deferredQuery, baseModel, info });
    return sortModels(filtered, sort);
  }, [entries, kind, deferredQuery, filter, sort]);

  const progress = useModelsProgress();
  const virtual = useVirtualGrid({
    scrollRef,
    gridRef: virtualGridRef,
    count: shown.length,
    minCardWidth: 170,
    gap: 10,
    cardHeightForWidth: modelCardHeight,
  });
  const effectiveKind = filter.startsWith("kind:") ? filter.slice("kind:".length) : kind;
  const selected = useMemo(() => entries.find((e) => e.path === selectedPath) ?? null, [entries, selectedPath]);
  // Not looked up yet, and missing information or a preview: models with both (from a .cm-info.json and an image
  // next to the file, for example) are not looked up again
  const missing = useMemo(
    () => shown.filter((e) => e.civitai === null && (!e.info || !e.hasThumbnail)),
    [shown],
  );

  const run = (job: () => Promise<JobSummary>) => {
    job()
      .then((summary) => {
        notify(summary.failed.length ? "warning" : "info", summaryText(summary));
        for (const failure of summary.failed.slice(0, 3)) notify("error", failure);
      })
      .catch((e) => notify("error", String(e)));
  };

  const openModelMenu = (entry: ModelEntry, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedPath(entry.path);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: modelMenuItems(entry, {
        busy: models.busy,
        onUse,
        onFetchCivitai: (target) => run(() => models.fetchCivitai([target.path], target.civitai !== null)),
        onHash: (target) => run(() => models.hash([target.path])),
        onEditInfo: (target) => {
          setSelectedPath(target.path);
          setEditingPath(target.path);
        },
        onRename: (target) => setRenaming(target),
        onDelete: (target) => setConfirmDelete(target),
        notify,
      }),
    });
  };

  const executeRename = (entry: ModelEntry, newName: string) => {
    setRenaming(null);
    const { stem } = splitFileName(entry.fileName);
    if (newName === stem) return;
    void models
      .rename(entry.path, newName)
      .then((nextPath) => {
        notify("info", `Renamed to ${nextPath.split(/[\\/]/).pop() ?? newName}`);
        setSelectedPath((cur) => (cur === entry.path ? nextPath : cur));
        setEditingPath((cur) => (cur === entry.path ? nextPath : cur));
      })
      .catch((e) => notify("error", String(e)));
  };

  const executeDelete = (entry: ModelEntry) => {
    setConfirmDelete(null);
    void models
      .remove(entry.path)
      .then(() => {
        notify("info", `Moved ${entry.fileName} to the recycle bin`);
        setSelectedPath((cur) => (cur === entry.path ? null : cur));
        setEditingPath((cur) => (cur === entry.path ? null : cur));
      })
      .catch((e) => notify("error", String(e)));
  };

  if (!models.available) {
    return (
      <div className="models-empty">
        Model management reads the models folder, so it is only available in the desktop app.
      </div>
    );
  }

  if (list && !list.modelsDir) {
    return (
      <div className="models-empty">
        <p>The models folder was not found.</p>
        <button type="button" className="primary-button" onClick={onOpenSettings}>
          Choose the models folder
        </button>
      </div>
    );
  }

  const renamingParts = renaming ? splitFileName(renaming.fileName) : null;
  return (
    <div className="models-view">
      <aside className="models-sidebar">
        <button type="button" className={`kind-item ${kind === null ? "active" : ""}`} onClick={() => selectKind(null)}>
          <span>All models</span>
          <span className="count">{entries.length}</span>
        </button>
        {counts.map(([k, count]) => (
          <button key={k} type="button" className={`kind-item ${kind === k ? "active" : ""}`} onClick={() => selectKind(k)}>
            <span>{kindLabel(k)}</span>
            <span className="count">{count}</span>
          </button>
        ))}
      </aside>

      <section className="models-main" ref={scrollRef}>
        <div className="models-toolbar">
          <div className="search-box">
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder="Search name, trigger word, tag, hash..."
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <select className="text-input" value={filter} onChange={(e) => selectFilter(e.target.value)}>
            <option value="all">All models</option>
            {bases.length > 0 && (
              <optgroup label="Base model">
                {bases.map((b) => (
                  <option key={`base:${b}`} value={`base:${b}`}>
                    {b}
                  </option>
                ))}
              </optgroup>
            )}
            {counts.length > 0 && (
              <optgroup label="Kind">
                {counts.map(([k]) => (
                  <option key={`kind:${k}`} value={`kind:${k}`}>
                    {kindLabel(k)}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Information">
              <option value="info:withInfo">{INFO_FILTERS.withInfo}</option>
              <option value="info:withoutInfo">{INFO_FILTERS.withoutInfo}</option>
            </optgroup>
          </select>
          <select className="text-input" value={sort} onChange={(e) => setSort(e.target.value as ModelSort)}>
            <optgroup label="Name">
              <option value="name-asc">Name: A → Z</option>
              <option value="name-desc">Name: Z → A</option>
            </optgroup>
            <optgroup label="File size">
              <option value="size-desc">Size: largest first</option>
              <option value="size-asc">Size: smallest first</option>
            </optgroup>
            <optgroup label="Modified">
              <option value="modified-desc">Modified: newest first</option>
              <option value="modified-asc">Modified: oldest first</option>
            </optgroup>
          </select>
          <IconButton
            icon="restore"
            className="filter-reset-button"
            size={14}
            title="Reset filter and sort"
            disabled={filter === DEFAULT_MODELS_FILTER && sort === DEFAULT_MODELS_SORT}
            onClick={resetFilterAndSort}
          />
          <span className="spacer" />
          <button
            type="button"
            className="secondary-button"
            disabled={models.busy || !missing.length}
            title="Hash the files (if needed) and look them up on Civitai: only models shown here without information or a preview. Files already looked up are skipped."
            onClick={() => run(() => models.fetchCivitai(missing.map((e) => e.path)))}
          >
            Get info from Civitai ({missing.length})
          </button>
          <IconButton
            icon="repeat"
            title="Rescan the models folder"
            disabled={models.busy || models.loading}
            onClick={() => void refresh().catch((e) => notify("error", String(e)))}
          />
          <IconButton
            icon="settings"
            title="Model settings: models folder, Civitai"
            active={showSettings}
            onClick={() => setShowSettings((v) => !v)}
          />
        </div>

        {showSettings && (
          <SettingsPanel
            models={models}
            modelsDir={list?.modelsDir ?? null}
            onChangeFolder={onOpenSettings}
            onClose={() => setShowSettings(false)}
            notify={notify}
          />
        )}

        {models.busy && (
          <div className="models-progress">
            <span>
              {progress
                ? `${progress.task === "hash" || progress.fraction < 1 ? "Hashing" : "Asking Civitai"} ${progress.current + 1}/${progress.total}: ${progress.name}`
                : "Working..."}
            </span>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${
                    progress && progress.total > 0
                      ? Math.min(100, Math.max(0, ((progress.current + progress.fraction) / progress.total) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
            <button type="button" className="link-button small" onClick={() => void models.cancel()}>
              Cancel
            </button>
          </div>
        )}

        {models.loading && !list ? (
          <div className="models-empty">Scanning the models folder...</div>
        ) : shown.length === 0 ? (
          <div className="models-empty">{entries.length ? "No models match" : "No model files found in this folder"}</div>
        ) : (
          <div ref={virtualGridRef} className="virtual-grid-shell" style={{ height: virtual.totalHeight }}>
            <div
              className="model-grid"
              style={{
                transform: `translateY(${virtual.offsetTop}px)`,
                gridTemplateColumns: `repeat(${virtual.columns}, minmax(0, 1fr))`,
                gridAutoRows: `${virtual.cardHeight}px`,
              }}
            >
              {shown.slice(virtual.startIndex, virtual.endIndex).map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  className={`model-card ${entry.path === selectedPath ? "selected" : ""}`}
                  onClick={() => {
                    setSelectedPath(entry.path);
                    if (editingPath !== entry.path) setEditingPath(null);
                  }}
                  onDoubleClick={() => {
                    if (entry.kind === "checkpoints") onUse(entry, "model");
                    else if (entry.kind === "diffusion_models") onUse(entry, "animaModel");
                    else if (entry.kind === "text_encoders") onUse(entry, "textEncoder");
                  }}
                  onContextMenu={(e) => openModelMenu(entry, e)}
                  title={entry.comfyName}
                >
                  <Thumbnail entry={entry} />
                  <div className="model-card-title">{modelTitle(entry)}</div>
                  <div className="model-card-sub">
                    {effectiveKind === null && <span className="kind-badge">{kindLabel(entry.kind)}</span>}
                    {entry.info?.baseModel && <span>{entry.info.baseModel}</span>}
                    <span>{formatSize(entry.size)}</span>
                    {entry.civitai === "notFound" && <span className="muted">not on Civitai</span>}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <aside className="models-detail-panel">
        {selected ? (
          <Details
            entry={selected}
            models={models}
            editing={editingPath === selected.path}
            onSetEditing={(v) => setEditingPath(v ? selected.path : null)}
            onUse={onUse}
            onRename={() => setRenaming(selected)}
            onDelete={() => setConfirmDelete(selected)}
            onContextMenu={(e) => openModelMenu(selected, e)}
            run={run}
            notify={notify}
          />
        ) : (
          <div className="models-empty small">Select a model to see its details</div>
        )}
      </aside>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {renaming && renamingParts && (
        <RenameDialog
          title="Rename model file"
          initialValue={renamingParts.stem}
          suffix={renamingParts.ext}
          detail="Sidecar preview and info files are renamed along with the model."
          onConfirm={(name) => executeRename(renaming, name)}
          onCancel={() => setRenaming(null)}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title="Delete model"
          message={`Move "${confirmDelete.fileName}" to the recycle bin?`}
          detail="Any preview image or info files beside this model will also be moved to the recycle bin."
          confirmLabel="Move to recycle bin"
          onConfirm={() => executeDelete(confirmDelete)}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
