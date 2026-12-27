import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { Backend } from "../../lib/backend";
import type { ModelSettings, Models } from "../../lib/models";

interface Props {
  backend: Backend;
  models: Models;
  onRestartBackend: () => Promise<void>;
  onModelsDirChanged: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

/** Models folder location and Civitai integration settings */
export function ModelsSettingsTab({ backend, models, onRestartBackend, onModelsDirChanged, notify }: Props) {
  const info = backend.info;
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<ModelSettings | null>(null);
  const [draft, setDraft] = useState<ModelSettings | null>(null);

  useEffect(() => {
    if (!models.available) return;
    let cancelled = false;
    void models
      .settings()
      .then((s) => {
        if (!cancelled) {
          setSaved(s);
          setDraft(s);
        }
      })
      .catch((e) => {
        if (!cancelled) notify("error", String(e));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models.available]);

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

  const setModelsDir = (path: string | null) =>
    act(async () => {
      await backend.setModelsDir(path);
      onModelsDirChanged();
    });

  const chooseModelsDir = () => {
    if (!info) return;
    return act(async () => {
      const dir = await open({ directory: true, defaultPath: info.modelsDir });
      if (typeof dir === "string") {
        await backend.setModelsDir(dir);
        onModelsDirChanged();
      }
    });
  };

  const restart = () =>
    act(async () => {
      await onRestartBackend();
      await backend.reload();
    });

  const civitaiChanged =
    saved !== null &&
    draft !== null &&
    (saved.civitaiApiKey !== draft.civitaiApiKey || saved.showNsfwPreviews !== draft.showNsfwPreviews);

  const saveCivitai = () => {
    if (!draft) return;
    return act(async () => {
      await models.saveSettings(draft);
      setSaved(draft);
      notify("info", "Saved Civitai settings");
    });
  };

  const running = info?.status.phase === "running";
  const modelsMismatch =
    Boolean(info && running && info.mountedModelsDir !== null && info.mountedModelsDir !== info.modelsDir);
  const isDefault = info ? info.modelsDir === info.defaultModelsDir : true;

  return (
    <div className="settings-tab-body">
      {info && (
        <section className="settings-section">
          <div className="model-section-label">Models folder</div>
          <div className="name-format-row">
            <input className="text-input" value={info.modelsDir} readOnly title={info.modelsDir} />
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void chooseModelsDir()}>
              Change...
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy || isDefault}
              onClick={() => void setModelsDir(null)}
            >
              Default
            </button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void act(backend.openModels)}>
              Open
            </button>
          </div>
          <div className="muted small">
            ComfyUI&apos;s layout: checkpoints, loras, vae, embeddings, upscale_models, ... The Models view and ComfyUI
            both use this folder. Default: {info.defaultModelsDir}
          </div>
          {modelsMismatch && info.mountedModelsDir && (
            <div className="name-hint small error-text">
              The running ComfyUI still reads models from {info.mountedModelsDir}.{" "}
              <button type="button" className="link-button small" disabled={busy} onClick={() => void restart()}>
                Restart ComfyUI
              </button>
            </div>
          )}
        </section>
      )}

      {models.available && draft && (
        <section className="settings-section">
          <div className="model-section-label">Civitai</div>
          <div className="settings-field-stack">
            <label className="dialog-label" htmlFor="civitai-key">
              Civitai API key (optional)
            </label>
            <input
              id="civitai-key"
              className="text-input"
              type="password"
              value={draft.civitaiApiKey ?? ""}
              placeholder="Only for models that need a Civitai login"
              onChange={(e) => setDraft({ ...draft, civitaiApiKey: e.target.value || null })}
            />
            <label className="check">
              <input
                type="checkbox"
                checked={draft.showNsfwPreviews}
                onChange={(e) => setDraft({ ...draft, showNsfwPreviews: e.target.checked })}
              />
              Use NSFW preview images from Civitai
            </label>
          </div>
          <div className="dialog-actions">
            <span className="spacer" />
            <button
              type="button"
              className="secondary-button"
              disabled={!civitaiChanged || busy}
              onClick={() => saved && setDraft(saved)}
            >
              Revert
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={!civitaiChanged || busy}
              onClick={() => void saveCivitai()}
            >
              Save
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
