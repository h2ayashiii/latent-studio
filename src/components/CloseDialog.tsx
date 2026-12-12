import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Props {
  onCancel: () => void;
  /** Before the backend stops: disconnect from ComfyUI */
  onStopping: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

/**
 * Shown when the window is closed while ComfyUI runs in WSL: stop it and quit (the default, Enter),
 * cancel, or quit and leave it running. Stopping takes a while; the dialog stays until the app closes.
 */
export function CloseDialog({ onCancel, onStopping, notify }: Props) {
  const [stopping, setStopping] = useState(false);
  const defaultRef = useRef<HTMLButtonElement>(null);

  useEffect(() => defaultRef.current?.focus(), []);
  useEffect(() => {
    if (stopping) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stopping, onCancel]);

  const quit = (stopBackend: boolean) => {
    if (stopBackend) {
      setStopping(true);
      onStopping();
    }
    invoke("app_quit", { stopBackend }).catch((e) => {
      setStopping(false);
      notify("error", String(e));
    });
  };

  return (
    <div className="dialog-backdrop">
      <div className="dialog close-dialog" role="alertdialog" aria-label="Quit" aria-busy={stopping}>
        <div className="dialog-header">
          <span>Quit Latent Studio</span>
        </div>
        {stopping ? (
          <p className="close-dialog-text">
            <span className="spinner" aria-hidden /> Stopping the backend (ComfyUI in WSL)... The app closes when it
            has stopped.
          </p>
        ) : (
          <>
            <p className="close-dialog-text">ComfyUI is running in WSL. Stop it before quitting?</p>
            <p className="muted small">
              If you leave it running, it keeps using memory and the GPU. The app uses it again the next time it
              starts.
            </p>
            <div className="dialog-actions">
              <button type="button" className="link-button small" onClick={() => quit(false)}>
                Quit and leave it running
              </button>
              <span className="spacer" />
              <button type="button" className="secondary-button" onClick={onCancel}>
                Cancel
              </button>
              <button type="button" className="primary-button" ref={defaultRef} onClick={() => quit(true)}>
                Stop and quit
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
