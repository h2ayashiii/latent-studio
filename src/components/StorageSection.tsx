import { useState } from "react";
import type { Backend, BackendPhase, StorageUsage } from "../lib/backend";
import { formatSize } from "../lib/models";

/** The folders in the backend's volumes, in the order shown (ids from plan.rs, STORAGE_FOLDERS) */
export const STORAGE_LABELS: Record<string, { label: string; detail: string; child?: boolean }> = {
  app: { label: "ComfyUI volume", detail: "ComfyUI, the extra nodes and the folders below" },
  cache: {
    label: "Download cache",
    detail: "Files that extra nodes download (Hugging Face and others). Downloaded again when needed.",
    child: true,
  },
  inputs: {
    label: "Sent images",
    detail: "Images sent for Image to Image, ControlNet and IPAdapter. Sent again with each generation.",
    child: true,
  },
  preprocessors: {
    label: "Preprocessor models",
    detail: "ControlNet preprocessor models. Downloaded again the next time a preprocessor runs.",
    child: true,
  },
  packages: { label: "Python packages", detail: "PyTorch and the other packages (removed with Uninstall)" },
};

/** Removable folders that are checked when the sizes first come in (preprocessor models are large to download again) */
const CHECKED_FIRST = ["cache", "inputs"];

interface Props {
  backend: Backend;
  phase: BackendPhase;
  notify: (kind: "error" | "info", message: string) => void;
}

/**
 * Sizes of the backend's volumes and freeing space in them. Sizes are read on request only: reading
 * them starts a short-lived container while ComfyUI is stopped.
 */
export function StorageSection({ backend, phase, notify }: Props) {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [selected, setSelected] = useState<string[]>(CHECKED_FIRST);
  const [working, setWorking] = useState<"reading" | "removing" | null>(null);
  const [confirm, setConfirm] = useState(false);

  const canRead = phase === "stopped" || phase === "running";
  const canRemove = phase === "stopped";

  const read = () => {
    setWorking("reading");
    backend
      .storageUsage()
      .then(setUsage)
      .catch((e) => notify("error", String(e)))
      .finally(() => setWorking(null));
  };

  const removable = usage?.folders.filter((f) => f.removable) ?? [];
  const chosen = removable.filter((f) => selected.includes(f.id));
  const chosenBytes = chosen.reduce((sum, f) => sum + f.bytes, 0);

  const remove = () => {
    setConfirm(false);
    setWorking("removing");
    backend
      .cleanStorage(chosen.map((f) => f.id))
      .then((after) => {
        const left = after.folders.filter((f) => chosen.some((c) => c.id === f.id)).reduce((sum, f) => sum + f.bytes, 0);
        setUsage(after);
        notify("info", `Removed ${formatSize(Math.max(0, chosenBytes - left))} from WSL`);
      })
      .catch((e) => notify("error", String(e)))
      .finally(() => setWorking(null));
  };

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <>
      <div className="log-header">
        <span>Storage in WSL</span>
        <span className="storage-actions">
          {usage && (
            <button type="button" className="link-button small" onClick={() => setUsage(null)}>
              Hide
            </button>
          )}
          <button
            type="button"
            className="link-button small"
            disabled={!canRead || working !== null}
            title={canRead ? "Read the sizes of the folders in WSL" : "Available when ComfyUI is installed and idle"}
            onClick={read}
          >
            {working === "reading" ? "Reading..." : usage ? "Read again" : "Show sizes"}
          </button>
        </span>
      </div>
      {usage && (
        <div className="storage-box">
          <ul className="storage-list">
            {usage.folders.map((f) => {
              const meta = STORAGE_LABELS[f.id] ?? { label: f.id, detail: "" };
              return (
                <li key={f.id} className={meta.child ? "storage-item child" : "storage-item"} title={meta.detail}>
                  {f.removable ? (
                    <input
                      type="checkbox"
                      aria-label={`Remove ${meta.label}`}
                      checked={selected.includes(f.id)}
                      disabled={working !== null}
                      onChange={() => toggle(f.id)}
                    />
                  ) : (
                    <span />
                  )}
                  <span className="storage-label">{meta.label}</span>
                  <span className="storage-detail">{meta.detail}</span>
                  <span className="storage-size">{formatSize(f.bytes)}</span>
                </li>
              );
            })}
          </ul>
          {usage.diskBytes !== null && (
            <p className="storage-disk small muted" title={usage.diskPath ?? undefined}>
              The session&apos;s disk file on Windows: {formatSize(usage.diskBytes)}. It may not get smaller when files
              are removed; wslc reuses the space.
            </p>
          )}
          <div className="dialog-actions storage-remove">
            {confirm ? (
              <>
                <span className="danger-note">
                  Remove {chosen.map((f) => STORAGE_LABELS[f.id]?.label ?? f.id).join(", ")} ({formatSize(chosenBytes)})?
                </span>
                <button type="button" className="danger-button" onClick={remove}>
                  Remove
                </button>
                <button type="button" className="link-button small" onClick={() => setConfirm(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button
                type="button"
                className="secondary-button"
                disabled={!canRemove || working !== null || chosen.length === 0}
                title={canRemove ? "Empty the checked folders" : "Stop ComfyUI first"}
                onClick={() => setConfirm(true)}
              >
                {working === "removing" ? "Removing..." : `Remove checked (${formatSize(chosenBytes)})`}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
