import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { Backend, BackendSettings } from "../../lib/backend";
import type { ComfyState } from "../../lib/useComfy";

export type RuntimeSettings = Pick<BackendSettings, "port" | "gpu" | "autoStart" | "extraArgs">;

export const runtimeOf = (s: BackendSettings): RuntimeSettings => ({
  port: s.port,
  gpu: s.gpu,
  autoStart: s.autoStart,
  extraArgs: s.extraArgs,
});

const STATUS_LABELS: Record<ComfyState["status"], string> = {
  disconnected: "Not connected",
  connecting: "Connecting...",
  connected: "Connected",
  error: "Connection failed",
};

interface Props {
  comfy: ComfyState;
  onConnect: (url: string) => void;
  onDisconnect: () => void;
  onRefreshComfy: () => void;
  backend: Backend;
  startedWith: string | null;
  onStartedWithChange: (value: string | null) => void;
  onRestartBackend: () => Promise<void>;
  notify: (kind: "error" | "info", message: string) => void;
}

/** ComfyUI server connection and WSL startup options */
export function ComfySettingsTab({
  comfy,
  onConnect,
  onDisconnect,
  onRefreshComfy,
  backend,
  startedWith,
  onStartedWithChange,
  onRestartBackend,
  notify,
}: Props) {
  const [url, setUrl] = useState(comfy.url);
  const connecting = comfy.status === "connecting";

  const info = backend.info;
  const [draft, setDraft] = useState<RuntimeSettings | null>(info ? runtimeOf(info.settings) : null);
  const [portText, setPortText] = useState<string>(info ? String(info.settings.port) : "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setUrl(comfy.url);
  }, [comfy.url]);

  useEffect(() => {
    if (!draft && info) {
      setDraft(runtimeOf(info.settings));
      setPortText(String(info.settings.port));
    }
  }, [info, draft]);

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

  const renderRuntimeSection = () => {
    if (!info || !draft) return null;
    const current = JSON.stringify(runtimeOf(info.settings));
    const trimmedPort = portText.trim();
    const parsedPort = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : Number.NaN;
    const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
    const effectiveDraft: RuntimeSettings = portValid ? { ...draft, port: parsedPort } : draft;
    const changed = !portValid || JSON.stringify(effectiveDraft) !== current;
    const running = info.status.phase === "running";
    const runtimeMismatch = running && startedWith !== null && startedWith !== current;
    const update = (patch: Partial<RuntimeSettings>) => setDraft({ ...draft, ...patch });

    const save = () => {
      if (!portValid) return;
      return act(async () => {
        await backend.saveSettings({ ...info.settings, ...effectiveDraft });
        notify("info", "Saved ComfyUI startup settings");
      });
    };
    const restart = () =>
      act(async () => {
        await onRestartBackend();
        onStartedWithChange(current);
        await backend.reload();
      });

    return (
      <section className="settings-section">
        <div className="model-section-label">ComfyUI startup (WSL)</div>
        <div className="settings-grid">
          <label htmlFor="settings-port">Port</label>
          <input
            id="settings-port"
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

          <label htmlFor="settings-extra-args">Extra arguments</label>
          <input
            id="settings-extra-args"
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

        {runtimeMismatch && (
          <div className="name-hint small error-text">
            The running ComfyUI still uses the old settings.{" "}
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
      </section>
    );
  };

  return (
    <div className="settings-tab-body">
      <section className="settings-section">
        <div className="model-section-label">Connection</div>
        <label className="dialog-label" htmlFor="comfy-url">
          Server address
        </label>
        <div className="dialog-row">
          <input
            id="comfy-url"
            className="text-input"
            value={url}
            spellCheck={false}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !connecting && onConnect(url.trim())}
          />
          {comfy.status === "connected" ? (
            <button type="button" className="secondary-button" onClick={onDisconnect}>
              Disconnect
            </button>
          ) : (
            <button type="button" className="primary-button" disabled={connecting} onClick={() => onConnect(url.trim())}>
              Connect
            </button>
          )}
        </div>

        <div className={`dialog-status ${comfy.status}`}>
          <span className="dot" />
          <span>{STATUS_LABELS[comfy.status]}</span>
          {comfy.message && <span className="dialog-status-message">{comfy.message}</span>}
        </div>

        {comfy.status === "connected" && comfy.options && (
          <div className="dialog-stats">
            <span>{comfy.options.checkpoints.length} checkpoints</span>
            <span>{comfy.options.diffusionModels.length} diffusion models</span>
            <span>{comfy.options.textEncoders.length} text encoders</span>
            <span>{comfy.options.vaes.length} VAEs</span>
            <span>{comfy.options.upscaleModels.length} upscale models</span>
            <button type="button" className="link-button small" onClick={onRefreshComfy}>
              Reload lists
            </button>
          </div>
        )}

        <p className="dialog-note">
          Only addresses on this computer (127.0.0.1 / localhost) can be used.
          {isTauri()
            ? " Requests are sent from the app itself, so ComfyUI needs no extra options."
            : " In a browser, start ComfyUI with --enable-cors-header http://localhost:1420."}{" "}
          While not connected, Generate makes placeholder images.
        </p>
      </section>

      {renderRuntimeSection()}
    </div>
  );
}
