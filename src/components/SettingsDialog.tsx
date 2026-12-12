import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { Backend, BackendSettings } from "../lib/backend";
import { IconButton } from "./Controls";

interface Props {
  backend: Backend;
  onRestartBackend: () => Promise<void>;
  /** The models folder changed: list the models again */
  onModelsDirChanged: () => void;
  onClose: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

type Runtime = Pick<BackendSettings, "port" | "gpu" | "autoStart" | "extraArgs">;

const runtimeOf = (s: BackendSettings): Runtime => ({
  port: s.port,
  gpu: s.gpu,
  autoStart: s.autoStart,
  extraArgs: s.extraArgs,
});

/** App settings: the models folder and how ComfyUI starts. They apply at the next start of ComfyUI. */
export function SettingsDialog({ backend, onRestartBackend, onModelsDirChanged, onClose, notify }: Props) {
  const info = backend.info;
  const [draft, setDraft] = useState<Runtime | null>(info ? runtimeOf(info.settings) : null);
  const [busy, setBusy] = useState(false);
  // The runtime settings ComfyUI started with, kept while it runs
  const [startedWith, setStartedWith] = useState<string | null>(null);

  useEffect(() => {
    if (!draft && info) setDraft(runtimeOf(info.settings));
  }, [info, draft]);

  const phase = info?.status.phase;
  const current = info ? JSON.stringify(runtimeOf(info.settings)) : null;
  useEffect(() => {
    if (phase === "running") setStartedWith((s) => s ?? current);
    else setStartedWith(null);
    // Only the settings at the moment it starts running count
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  if (!info || !draft) return null;
  const changed = JSON.stringify(draft) !== current;
  const running = phase === "running";
  const modelsMismatch = running && info.mountedModelsDir !== null && info.mountedModelsDir !== info.modelsDir;
  const runtimeMismatch = running && startedWith !== null && startedWith !== current;
  const update = (patch: Partial<Runtime>) => setDraft({ ...draft, ...patch });
  const isDefault = info.modelsDir === info.defaultModelsDir;

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      notify("error", String(e));
    } finally {
      setBusy(false);
    }
  };
  const setModels = (path: string | null) =>
    act(async () => {
      await backend.setModelsDir(path);
      onModelsDirChanged();
    });
  const chooseModels = async () => {
    const dir = await open({ directory: true, defaultPath: info.modelsDir });
    if (typeof dir === "string") await setModels(dir);
  };
  const save = () => act(() => backend.saveSettings({ ...info.settings, ...draft }));
  const restart = () =>
    act(async () => {
      await onRestartBackend();
      setStartedWith(null);
      await backend.reload();
    });

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog settings-dialog" role="dialog" aria-label="Settings">
        <div className="dialog-header">
          <span>Settings</span>
          <IconButton icon="close" title="Close" onClick={onClose} />
        </div>

        <div className="model-section-label">Models folder</div>
        <div className="name-format-row">
          <input className="text-input" value={info.modelsDir} readOnly title={info.modelsDir} />
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void chooseModels()}>
            Change...
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy || isDefault}
            onClick={() => void setModels(null)}
          >
            Default
          </button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void act(backend.openModels)}>
            Open
          </button>
        </div>
        <div className="muted small">
          ComfyUI&apos;s layout: checkpoints, loras, vae, embeddings, upscale_models, ... The Models view and ComfyUI both
          use this folder. Default: {info.defaultModelsDir}
        </div>

        <div className="model-section-label">ComfyUI</div>
        <div className="settings-grid">
          <label htmlFor="port">Port</label>
          <input
            id="port"
            className="text-input narrow"
            type="number"
            min={1024}
            max={65535}
            value={draft.port}
            onChange={(e) => update({ port: Number(e.target.value) })}
          />

          <span />
          <div className="dialog-row">
            <label className="check">
              <input
                type="checkbox"
                checked={draft.gpu}
                disabled={info.settings.torch === "cpu"}
                onChange={(e) => update({ gpu: e.target.checked })}
              />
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

        {(modelsMismatch || runtimeMismatch) && (
          <div className="name-hint small error-text">
            {modelsMismatch
              ? `The running ComfyUI still reads models from ${info.mountedModelsDir}.`
              : "The running ComfyUI still uses the old settings."}{" "}
            <button type="button" className="link-button small" disabled={busy} onClick={() => void restart()}>
              Restart ComfyUI
            </button>
          </div>
        )}

        <div className="dialog-actions">
          <span className="muted small">Changes apply when ComfyUI starts.</span>
          <span className="spacer" />
          <button type="button" className="secondary-button" disabled={!changed || busy} onClick={() => setDraft(runtimeOf(info.settings))}>
            Revert
          </button>
          <button type="button" className="primary-button" disabled={!changed || busy} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
