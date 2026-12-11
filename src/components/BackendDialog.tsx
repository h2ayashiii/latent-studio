import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import {
  isBusy,
  PHASE_LABELS,
  type Backend,
  type BackendSettings,
  type ModelLayout,
  type TorchVariant,
} from "../lib/backend";
import { IconButton } from "./Controls";

interface Props {
  backend: Backend;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

const TORCH_LABELS: Record<TorchVariant, string> = {
  cu130: "CUDA 13.0 (NVIDIA driver 580 or newer)",
  cu126: "CUDA 12.6 (older drivers and GPUs)",
  cpu: "CPU only",
};

const LAYOUT_LABELS: Record<ModelLayout, string> = {
  stabilityMatrix: "Stability Matrix (StableDiffusion, Lora, VAE, ...)",
  comfyui: "ComfyUI (checkpoints, loras, vae, ...)",
};

/** Settings, setup, start/stop and the log of ComfyUI in the WSL container */
export function BackendDialog({ backend, onStart, onStop, onClose, notify }: Props) {
  const info = backend.info;
  const [draft, setDraft] = useState<BackendSettings | null>(info?.settings ?? null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [versions, setVersions] = useState<string[] | null>(null);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!draft && info) setDraft(info.settings);
  }, [info, draft]);

  useEffect(() => {
    const el = logRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [backend.logs]);

  if (!info || !draft) return null;
  const { phase, message } = info.status;
  const busy = isBusy(phase);
  const changed = JSON.stringify(draft) !== JSON.stringify(info.settings);
  const update = (patch: Partial<BackendSettings>) => setDraft({ ...draft, ...patch });

  const run = (action: () => Promise<unknown>) => {
    action().catch((e) => notify("error", String(e)));
  };
  const save = () => backend.saveSettings(draft);

  const pickFolder = async () => {
    const dir = await open({ directory: true, defaultPath: draft.modelsDir ?? undefined });
    if (typeof dir === "string") update({ modelsDir: dir });
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog backend-dialog" role="dialog" aria-label="Backend">
        <div className="dialog-header">
          <span>Backend: ComfyUI in a WSL container</span>
          <IconButton icon="close" title="Close" onClick={onClose} />
        </div>

        <div className={`dialog-status backend-${phase}`}>
          <span className="dot" />
          <span>{PHASE_LABELS[phase]}</span>
          <span className="spacer" />
          {phase === "needsSetup" || phase === "unsupported" ? null : phase === "running" || phase === "starting" ? (
            <button type="button" className="secondary-button" disabled={phase === "starting"} onClick={onStop}>
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              disabled={phase !== "stopped" || changed}
              title={changed ? "Save the settings first" : undefined}
              onClick={onStart}
            >
              Start
            </button>
          )}
        </div>

        {message && <p className="backend-message">{message}</p>}

        {phase === "unsupported" && (
          <p className="dialog-note">
            WSL Containers (wslc.exe) was not found. Install or update WSL to a version that includes it, then restart
            the app. Without it, you can still connect to a ComfyUI that you start yourself (Connection settings), and
            the Models view uses the models folder set here.
          </p>
        )}
        <>
            {phase === "needsSetup" && (
              <p className="dialog-note">
                First, choose your models folder and run setup. Setup builds the container image, downloads ComfyUI{" "}
                {draft.comfyuiVersion} and PyTorch (several GB) and installs them in WSL. It runs once; afterwards
                ComfyUI starts with the app.
              </p>
            )}

            <div className="settings-grid">
              <label htmlFor="models-dir">Models folder</label>
              <div className="dialog-row">
                <input
                  id="models-dir"
                  className="text-input"
                  value={draft.modelsDir ?? ""}
                  placeholder="Not set: ComfyUI's own (empty) models folder"
                  spellCheck={false}
                  onChange={(e) => update({ modelsDir: e.target.value || null })}
                />
                <button type="button" className="secondary-button" onClick={() => void pickFolder()}>
                  Browse
                </button>
              </div>

              <label htmlFor="model-layout">Folder layout</label>
              <select
                id="model-layout"
                className="text-input"
                value={draft.modelLayout}
                onChange={(e) => update({ modelLayout: e.target.value as ModelLayout })}
              >
                {(Object.keys(LAYOUT_LABELS) as ModelLayout[]).map((k) => (
                  <option key={k} value={k}>
                    {LAYOUT_LABELS[k]}
                  </option>
                ))}
              </select>

              <label htmlFor="torch">PyTorch</label>
              <select
                id="torch"
                className="text-input"
                value={draft.torch}
                onChange={(e) => {
                  const torch = e.target.value as TorchVariant;
                  update({ torch, gpu: torch === "cpu" ? false : draft.gpu || draft.torch === "cpu" });
                }}
              >
                {(Object.keys(TORCH_LABELS) as TorchVariant[]).map((k) => (
                  <option key={k} value={k}>
                    {TORCH_LABELS[k]}
                  </option>
                ))}
              </select>

              <label htmlFor="port">Port</label>
              <div className="dialog-row">
                <input
                  id="port"
                  className="text-input narrow"
                  type="number"
                  min={1024}
                  max={65535}
                  value={draft.port}
                  onChange={(e) => update({ port: Number(e.target.value) })}
                />
                <label className="check">
                  <input type="checkbox" checked={draft.gpu} onChange={(e) => update({ gpu: e.target.checked })} />
                  Use the GPU
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.autoStart}
                    onChange={(e) => update({ autoStart: e.target.checked })}
                  />
                  Start with the app
                </label>
              </div>

              <label htmlFor="comfy-version">ComfyUI version</label>
              <div className="dialog-row">
                <input
                  id="comfy-version"
                  className="text-input"
                  value={draft.comfyuiVersion}
                  spellCheck={false}
                  list="comfy-versions"
                  onChange={(e) => update({ comfyuiVersion: e.target.value.trim() })}
                />
                <datalist id="comfy-versions">
                  {(versions ?? []).map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={loadingVersions}
                  title="Read ComfyUI's release tags from GitHub"
                  onClick={() => {
                    setLoadingVersions(true);
                    invoke<string[]>("backend_comfyui_versions")
                      .then((list) => {
                        setVersions(list);
                        notify("info", `${list.length} versions; the newest is ${list[0] ?? "unknown"}. Pick one in the box.`);
                      })
                      .catch((e) => notify("error", String(e)))
                      .finally(() => setLoadingVersions(false));
                  }}
                >
                  {loadingVersions ? "Loading..." : "List versions"}
                </button>
              </div>

              <label htmlFor="extra-args">Extra arguments</label>
              <input
                id="extra-args"
                className="text-input"
                value={draft.extraArgs}
                placeholder="e.g. --lowvram"
                spellCheck={false}
                onChange={(e) => update({ extraArgs: e.target.value })}
              />
            </div>

            <div className="dialog-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={!changed || busy}
                onClick={() => run(save)}
              >
                Save
              </button>
              {phase === "settingUp" ? (
                <button type="button" className="secondary-button" onClick={() => run(backend.cancelSetup)}>
                  Cancel setup
                </button>
              ) : (
                <button
                  type="button"
                  className={phase === "needsSetup" ? "primary-button" : "secondary-button"}
                  disabled={busy || phase === "running" || phase === "unsupported"}
                  title="Build the image and install ComfyUI and PyTorch. Already installed parts are kept."
                  onClick={() =>
                    run(async () => {
                      if (changed) await save();
                      await backend.setup();
                    })
                  }
                >
                  {changed ? "Save and run setup" : "Run setup"}
                </button>
              )}
              <span className="spacer" />
              <button type="button" className="link-button small" onClick={() => run(backend.openOutput)}>
                Output folder
              </button>
              {confirmRemove ? (
                <>
                  <span className="danger-note">Remove ComfyUI, PyTorch and caches from WSL?</span>
                  <button
                    type="button"
                    className="danger-button"
                    onClick={() => {
                      setConfirmRemove(false);
                      run(backend.remove);
                    }}
                  >
                    Remove
                  </button>
                  <button type="button" className="link-button small" onClick={() => setConfirmRemove(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="link-button small"
                  disabled={busy || phase === "running" || phase === "unsupported"}
                  onClick={() => setConfirmRemove(true)}
                >
                  Remove…
                </button>
              )}
            </div>
        </>

        <div className="log-header">
          <span>Log</span>
          <button type="button" className="link-button small" onClick={backend.clearLogs}>
            Clear
          </button>
        </div>
        <pre className="backend-log" ref={logRef}>
          {backend.logs.length ? backend.logs.join("\n") : "No output yet"}
        </pre>
      </div>
    </div>
  );
}
