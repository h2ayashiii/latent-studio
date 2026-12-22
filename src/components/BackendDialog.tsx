import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isBusy,
  isInstalled,
  PHASE_LABELS,
  useBackendLogs,
  type Backend,
  type Check,
  type CheckStatus,
  type TorchVariant,
} from "../lib/backend";
import { Dialog } from "./Dialog";
import { StorageSection } from "./StorageSection";

interface Props {
  backend: Backend;
  onClose: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

const TORCH_LABELS: Record<TorchVariant, string> = {
  cu130: "CUDA 13.0 (NVIDIA driver 580 or newer)",
  cu126: "CUDA 12.6 (older drivers and GPUs)",
  cpu: "CPU only",
};

const STATUS_MARKS: Record<CheckStatus, string> = { ok: "✓", warning: "!", error: "✕", info: "i" };

/** Install, update and uninstall ComfyUI in the WSL container, with a requirements check */
export function BackendDialog({ backend, onClose, notify }: Props) {
  const info = backend.info;
  const [torch, setTorch] = useState<TorchVariant | null>(info?.settings.torch ?? null);
  const [version, setVersion] = useState<string | null>(info?.settings.comfyuiVersion ?? null);
  const [versions, setVersions] = useState<string[] | null>(null);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!info) return;
    setTorch((t) => t ?? info.settings.torch);
    setVersion((v) => v ?? info.settings.comfyuiVersion);
  }, [info]);

  // Like a terminal: open at the newest line, and follow new lines unless scrolled up to read older ones
  const followRef = useRef(true);
  // Where the dialog last scrolled the log to: scrolling above it is the user's
  const autoTopRef = useRef(0);
  const stick = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    autoTopRef.current = el.scrollTop;
  };
  const logs = useBackendLogs();
  const shown = Boolean(info && torch && version);
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && followRef.current) stick(el);
  }, [logs, shown]);
  // The log's height changes when the lines above it change (requirements, messages): stay at the bottom
  useEffect(() => {
    const el = logRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followRef.current) stick(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown]);
  const onLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    // A scroll event can arrive after more lines came in, so only a move up stops following
    if (el.scrollTop < autoTopRef.current - 4) followRef.current = false;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) {
      followRef.current = true;
      autoTopRef.current = el.scrollTop;
    }
  };

  const { checks: readChecks, versions: readVersions } = backend;
  const checksGenRef = useRef(0);
  const runChecks = useCallback(
    (variant: TorchVariant) => {
      const gen = ++checksGenRef.current;
      setChecking(true);
      readChecks(variant)
        .then((result) => {
          if (checksGenRef.current === gen) setChecks(result);
        })
        .catch((e) => {
          if (checksGenRef.current === gen) notify("error", String(e));
        })
        .finally(() => {
          if (checksGenRef.current === gen) setChecking(false);
        });
    },
    [readChecks, notify],
  );

  useEffect(
    () => () => {
      checksGenRef.current += 1;
    },
    [],
  );

  // Check once when the dialog opens, and again when the PyTorch build changes
  useEffect(() => {
    if (torch) runChecks(torch);
  }, [torch, runChecks]);

  const loadVersions = useCallback(() => {
    setLoadingVersions(true);
    setVersionsError(null);
    readVersions()
      .then(setVersions)
      .catch((e) => setVersionsError(String(e)))
      .finally(() => setLoadingVersions(false));
  }, [readVersions]);

  // The release list, read once when the dialog opens (the app keeps it for a while)
  const versionsRequested = useRef(false);
  useEffect(() => {
    if (versionsRequested.current) return;
    versionsRequested.current = true;
    loadVersions();
  }, [loadVersions]);

  if (!info || !torch || !version) return null;
  const { phase, message } = info.status;
  const busy = isBusy(phase);
  const installed = isInstalled(phase);
  const blocked = checks?.some((c) => c.status === "error") ?? false;
  const changed = torch !== info.settings.torch || version !== info.settings.comfyuiVersion;
  const options = versions && !versions.includes(version) ? [version, ...versions] : (versions ?? [version]);

  const run = (action: () => Promise<unknown>) => {
    action().catch((e) => notify("error", String(e)));
  };
  const install = () =>
    run(async () => {
      if (changed) {
        const gpu = torch === "cpu" ? false : info.settings.gpu || info.settings.torch === "cpu";
        await backend.saveSettings({ ...info.settings, torch, comfyuiVersion: version, gpu });
      }
      await backend.setup();
    });

  return (
    <Dialog title="Backend: ComfyUI in a WSL container" ariaLabel="Backend" className="backend-dialog" onClose={onClose}>
      <div className={`dialog-status backend-${phase}`}>
        <span className="dot" />
        <span>{installed ? `Installed: ${PHASE_LABELS[phase]}` : PHASE_LABELS[phase]}</span>
      </div>
      {message && <p className="backend-message">{message}</p>}

        {phase === "unsupported" ? (
          <p className="dialog-note">
            WSL Containers (wslc.exe) was not found. Install or update WSL to a version that includes it, then restart
            the app. Without it, you can still connect to a ComfyUI that you start yourself (Connection settings).
          </p>
        ) : (
          !installed && (
            <p className="dialog-note">
              Setup builds the container image, downloads ComfyUI and PyTorch (several GB) and installs them in WSL. It
              runs once. The models folder, port and other options can be changed later in Settings.
            </p>
          )
        )}

        <div className="log-header">
          <span>Requirements</span>
          <button type="button" className="link-button small" disabled={checking} onClick={() => runChecks(torch)}>
            {checking ? "Checking..." : "Check again"}
          </button>
        </div>
        <ul className="check-list" aria-busy={checking}>
          {checks === null ? (
            <li className="muted small">Checking...</li>
          ) : (
            checks.map((c) => (
              <li key={c.id} className={`check-item check-${c.status}`}>
                <span className="check-mark" aria-label={c.status}>
                  {STATUS_MARKS[c.status]}
                </span>
                <span className="check-label">{c.label}</span>
                <span className="check-detail">{c.detail}</span>
              </li>
            ))
          )}
        </ul>

        <div className="settings-grid">
          <label htmlFor="torch">PyTorch</label>
          <select
            id="torch"
            className="text-input"
            value={torch}
            disabled={busy}
            onChange={(e) => setTorch(e.target.value as TorchVariant)}
          >
            {(Object.keys(TORCH_LABELS) as TorchVariant[]).map((k) => (
              <option key={k} value={k}>
                {TORCH_LABELS[k]}
              </option>
            ))}
          </select>

          <label htmlFor="comfy-version">ComfyUI version</label>
          <div className="dialog-row">
            <select
              id="comfy-version"
              className="text-input"
              value={version}
              disabled={busy}
              onChange={(e) => setVersion(e.target.value)}
            >
              {options.map((v, i) => (
                <option key={v} value={v}>
                  {versions && i === options.indexOf(versions[0]) ? `${v} (latest)` : v}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="secondary-button"
              disabled={loadingVersions || busy}
              title="Read ComfyUI's releases from GitHub"
              onClick={loadVersions}
            >
              {loadingVersions ? "Loading..." : "Reload"}
            </button>
          </div>
        </div>
        {versionsError && (
          <p className="name-hint small error-text">Could not read ComfyUI releases: {versionsError}</p>
        )}
        {installed && changed && (
          <p className="name-hint small">Run setup again to install this version or PyTorch build.</p>
        )}

        <div className="dialog-actions">
          {phase === "settingUp" ? (
            <button type="button" className="secondary-button" onClick={() => run(backend.cancelSetup)}>
              Cancel setup
            </button>
          ) : (
            <button
              type="button"
              className={installed ? "secondary-button" : "primary-button"}
              disabled={busy || phase === "running" || phase === "unsupported" || blocked}
              title={
                blocked
                  ? "Fix the failed requirements first"
                  : phase === "running"
                    ? "Stop ComfyUI first"
                    : "Build the image and install ComfyUI and PyTorch. Already installed parts are kept."
              }
              onClick={install}
            >
              {installed ? "Run setup again" : "Install"}
            </button>
          )}
          <span className="spacer" />
          {confirmRemove ? (
            <>
              <span className="danger-note">
                {info.session
                  ? `Remove ComfyUI, PyTorch and caches (the wslc session "${info.session}" and its storage)?`
                  : "Remove ComfyUI, PyTorch and caches from WSL?"}
              </span>
              <button
                type="button"
                className="danger-button"
                onClick={() => {
                  setConfirmRemove(false);
                  run(backend.remove);
                }}
              >
                Uninstall
              </button>
              <button type="button" className="link-button small" onClick={() => setConfirmRemove(false)}>
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              className="secondary-button"
              disabled={busy || phase === "running" || phase === "unsupported" || !info.hasSetup}
              title={phase === "running" ? "Stop ComfyUI first" : "Models and images are kept"}
              onClick={() => setConfirmRemove(true)}
            >
              Uninstall
            </button>
          )}
        </div>

        {installed && <StorageSection backend={backend} phase={phase} notify={notify} />}

        <div className="log-header">
          <span>Log</span>
          <button type="button" className="link-button small" onClick={backend.clearLogs}>
            Clear
          </button>
        </div>
        <pre className="backend-log" ref={logRef} onScroll={onLogScroll}>
          {logs.length ? logs.join("\n") : "No output yet"}
        </pre>
    </Dialog>
  );
}
