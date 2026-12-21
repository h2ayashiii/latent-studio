import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { Backend, BackendSettings } from "../lib/backend";
import { Dialog } from "./Dialog";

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
  const [portText, setPortText] = useState<string>(info ? String(info.settings.port) : "");
  const [busy, setBusy] = useState(false);
  // The runtime settings ComfyUI started with, kept while it runs
  const [startedWith, setStartedWith] = useState<string | null>(null);

  useEffect(() => {
    if (!draft && info) {
      setDraft(runtimeOf(info.settings));
      setPortText(String(info.settings.port));
    }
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
  const trimmedPort = portText.trim();
  const parsedPort = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : Number.NaN;
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
  const effectiveDraft: Runtime = portValid ? { ...draft, port: parsedPort } : draft;
  const changed = !portValid || JSON.stringify(effectiveDraft) !== current;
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
  const chooseModels = () =>
    act(async () => {
      const dir = await open({ directory: true, defaultPath: info.modelsDir });
      if (typeof dir === "string") {
        await backend.setModelsDir(dir);
        onModelsDirChanged();
      }
    });
  const save = () => {
    if (!portValid) return;
    return act(() => backend.saveSettings({ ...info.settings, ...effectiveDraft }));
  };
  const restart = () =>
    act(async () => {
      await onRestartBackend();
      setStartedWith(current);
      await backend.reload();
    });

  return (
    <Dialog title="Settings" className="settings-dialog" onClose={onClose}>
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
          value={portText}
          onChange={(e) => setPortText(e.target.value)}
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

      {!portValid && (
        <div className="name-hint small error-text">Port must be an integer between 1024 and 65535.</div>
      )}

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
        <button
          type="button"
          className="secondary-button"
          disabled={!changed || busy}
          onClick={() => {
            setDraft(runtimeOf(info.settings));
            setPortText(String(info.settings.port));
          }}
        >
          Revert
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={!changed || !portValid || busy}
          onClick={() => void save()}
        >
          Save
        </button>
      </div>
    </Dialog>
  );
}
