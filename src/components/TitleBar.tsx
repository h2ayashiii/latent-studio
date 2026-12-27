import type { ComfyState } from "../lib/useComfy";
import { isBusy, isInstalled, type BackendStatus } from "../lib/backend";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  comfy: ComfyState;
  /** null outside the Tauri app */
  backend: BackendStatus | null;
  /** Opens Settings on the Backend tab (install / uninstall) */
  onOpenBackend: () => void;
  onStartBackend: () => void;
  onStopBackend: () => void;
  onOpenSettings: () => void;
  view: View;
  onViewChange: (view: View) => void;
  onConnectToggle: () => void;
  onOpenHelp: () => void;
}

export type View = "generate" | "images" | "models";

const VIEW_LABELS: Record<View, string> = { generate: "Generate", images: "Images", models: "Models" };

export function TitleBar(props: Props) {
  const { comfy } = props;
  return (
    <div className="title-bar">
      <div className="view-switch" role="tablist" aria-label="View">
        {(Object.keys(VIEW_LABELS) as View[]).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={props.view === v}
            className={props.view === v ? "active" : ""}
            onClick={() => props.onViewChange(v)}
          >
            {VIEW_LABELS[v]}
          </button>
        ))}
      </div>
      <div className="title-actions">
        {props.backend && (
          <BackendControl
            status={props.backend}
            onOpen={props.onOpenBackend}
            onStart={props.onStartBackend}
            onStop={props.onStopBackend}
          />
        )}
        <ComfyControl comfy={comfy} onToggle={props.onConnectToggle} />
        <IconButton icon="help" title="Help" onClick={props.onOpenHelp} />
        <IconButton icon="settings" title="Settings" onClick={props.onOpenSettings} />
      </div>
    </div>
  );
}

/**
 * A control that looks like one button with a main status/action part and, while the feature is on,
 * a power button on the right that turns it off.
 */
function SplitControl({
  className,
  label,
  title,
  onMain,
  mainDisabled,
  powerTitle,
  onPower,
  powerDisabled,
}: {
  className: string;
  label: string;
  title?: string;
  /** Without it the main part only shows the state */
  onMain?: () => void;
  mainDisabled?: boolean;
  /** With it the control is "on" and shows the power button */
  powerTitle?: string;
  onPower?: () => void;
  powerDisabled?: boolean;
}) {
  const on = Boolean(onPower);
  return (
    <div className={`split-control ${on ? "on" : "off"} ${className}`}>
      {onMain ? (
        <button type="button" className="split-part split-main" title={title} disabled={mainDisabled} onClick={onMain}>
          <span className="dot" />
          {label}
        </button>
      ) : (
        <span className="split-part split-main split-state" title={title}>
          <span className="dot" />
          {label}
        </span>
      )}
      {on && (
        <button
          type="button"
          className="split-part split-power"
          title={powerTitle}
          aria-label={powerTitle}
          disabled={powerDisabled}
          onClick={onPower}
        >
          <Icon name="power" size={14} />
        </button>
      )}
    </div>
  );
}

const BACKEND_LABELS: Record<BackendStatus["phase"], string> = {
  unsupported: "Backend not available",
  needsSetup: "Install backend",
  settingUp: "Installing backend...",
  stopped: "Start backend",
  starting: "Starting backend...",
  running: "Backend running",
  stopping: "Stopping backend...",
};

/**
 * The backend (ComfyUI in WSL): main → install or start; power → stop.
 * Red: not installed, green: installed (a ring while stopped), yellow: busy.
 */
function BackendControl({
  status,
  onOpen,
  onStart,
  onStop,
}: {
  status: BackendStatus;
  onOpen: () => void;
  onStart: () => void;
  onStop: () => void;
}) {
  const { phase } = status;
  const on = phase === "starting" || phase === "running" || phase === "stopping";
  const main = !isInstalled(phase) ? onOpen : phase === "stopped" ? onStart : undefined;
  const hint: Partial<Record<BackendStatus["phase"], string>> = {
    unsupported: "WSL Containers was not found. Click for details.",
    needsSetup: "Install ComfyUI in a WSL container",
    settingUp: "Show the setup log",
    stopped: "Start ComfyUI in WSL",
  };
  return (
    <SplitControl
      className={`backend-${phase}`}
      label={BACKEND_LABELS[phase]}
      title={[hint[phase], status.message].filter(Boolean).join(" · ") || undefined}
      onMain={main}
      mainDisabled={isBusy(phase) && phase !== "settingUp"}
      powerTitle={on ? "Stop the backend" : undefined}
      onPower={on ? onStop : undefined}
      powerDisabled={phase === "stopping"}
    />
  );
}

/** ComfyUI connection: main → connect; power → disconnect */
function ComfyControl({ comfy, onToggle }: { comfy: ComfyState; onToggle: () => void }) {
  const connected = comfy.status === "connected";
  return (
    <SplitControl
      className={comfy.status}
      label={connected ? "ComfyUI connected" : comfy.status === "connecting" ? "Connecting..." : "Connect ComfyUI"}
      title={
        connected
          ? comfy.url
          : comfy.status === "error"
            ? `${comfy.message || "Connection failed"} · Click to try again`
            : `Connect to ${comfy.url}. Not connected: generation is simulated.`
      }
      onMain={connected ? undefined : onToggle}
      mainDisabled={comfy.status === "connecting"}
      powerTitle={connected ? `Disconnect from ${comfy.url}` : undefined}
      onPower={connected ? onToggle : undefined}
    />
  );
}
