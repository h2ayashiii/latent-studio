import { useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { ComfyState } from "../lib/useComfy";
import { IconButton } from "./Controls";

interface Props {
  state: ComfyState;
  onConnect: (url: string) => void;
  onDisconnect: () => void;
  onRefresh: () => void;
  onClose: () => void;
}

const STATUS_LABELS: Record<ComfyState["status"], string> = {
  disconnected: "Not connected",
  connecting: "Connecting...",
  connected: "Connected",
  error: "Connection failed",
};

/** Address of the ComfyUI server and the connection state */
export function ConnectionDialog({ state, onConnect, onDisconnect, onRefresh, onClose }: Props) {
  const [url, setUrl] = useState(state.url);
  const busy = state.status === "connecting";

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="ComfyUI connection">
        <div className="dialog-header">
          <span>ComfyUI Connection</span>
          <IconButton icon="close" title="Close" onClick={onClose} />
        </div>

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
            onKeyDown={(e) => e.key === "Enter" && !busy && onConnect(url.trim())}
          />
          {state.status === "connected" ? (
            <button type="button" className="secondary-button" onClick={onDisconnect}>
              Disconnect
            </button>
          ) : (
            <button type="button" className="primary-button" disabled={busy} onClick={() => onConnect(url.trim())}>
              Connect
            </button>
          )}
        </div>

        <div className={`dialog-status ${state.status}`}>
          <span className="dot" />
          <span>{STATUS_LABELS[state.status]}</span>
          {state.message && <span className="dialog-status-message">{state.message}</span>}
        </div>

        {state.status === "connected" && state.options && (
          <div className="dialog-stats">
            <span>{state.options.checkpoints.length} checkpoints</span>
            <span>{state.options.diffusionModels.length} diffusion models</span>
            <span>{state.options.textEncoders.length} text encoders</span>
            <span>{state.options.vaes.length} VAEs</span>
            <span>{state.options.upscaleModels.length} upscale models</span>
            <button type="button" className="link-button small" onClick={onRefresh}>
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
      </div>
    </div>
  );
}
