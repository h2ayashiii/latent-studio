import { KIND_LABELS } from "../defaults";
import type { Project, ProjectKind } from "../types";
import type { ComfyState } from "../lib/useComfy";
import { isBusy, isInstalled, type BackendStatus } from "../lib/backend";
import { IconButton, Menu } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  projects: Project[];
  activeId: string;
  comfy: ComfyState;
  /** null outside the Tauri app */
  backend: BackendStatus | null;
  /** The install / uninstall screen */
  onOpenBackend: () => void;
  onStartBackend: () => void;
  onStopBackend: () => void;
  onOpenSettings: () => void;
  view: View;
  onViewChange: (view: View) => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: (kind: ProjectKind) => void;
  onOpenConnection: () => void;
  onConnectToggle: () => void;
  onRefreshModels: () => void;
  onOpenQueue: () => void;
  onOpenHelp: () => void;
}

export type View = "generate" | "images" | "models";

const VIEW_LABELS: Record<View, string> = { generate: "Generate", images: "Images", models: "Models" };

export function TitleBar(props: Props) {
  const { projects, activeId, comfy } = props;
  const connected = comfy.status === "connected";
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
      <div className="tabs" role="tablist" hidden={props.view !== "generate"}>
        {projects.map((p) => (
          <div
            key={p.id}
            role="tab"
            aria-selected={p.id === activeId}
            className={`tab ${p.id === activeId ? "active" : ""}`}
            onClick={() => props.onSelect(p.id)}
            title={KIND_LABELS[p.kind]}
          >
            <Icon name={p.kind === "imageToImage" ? "image" : "file"} size={14} />
            <span className="tab-name">{p.name}</span>
            <span className="tab-kind">{p.kind === "imageToImage" ? "i2i" : "t2i"}</span>
            {projects.length > 1 && (
              <button
                type="button"
                className="tab-close"
                aria-label="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClose(p.id);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        ))}
        <Menu
          trigger={(open) => <IconButton icon="plus" title="New project" onClick={open} />}
          items={(Object.keys(KIND_LABELS) as ProjectKind[]).map((kind) => ({
            label: KIND_LABELS[kind],
            onSelect: () => props.onAdd(kind),
          }))}
        />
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
        <ComfyControl comfy={comfy} onOpen={props.onOpenConnection} onToggle={props.onConnectToggle} />
        <IconButton icon="list" title="Queue" onClick={props.onOpenQueue} />
        <IconButton icon="help" title="Help" onClick={props.onOpenHelp} />
        <Menu
          align="right"
          trigger={(open) => <IconButton icon="more" title="Menu" onClick={open} />}
          items={[
            ...(props.backend
              ? [
                  { label: "Settings...", onSelect: props.onOpenSettings },
                  { label: "Backend (install / uninstall)", onSelect: props.onOpenBackend },
                ]
              : []),
            { label: "Connection settings", onSelect: props.onOpenConnection },
            { label: "Reload model lists", onSelect: props.onRefreshModels, disabled: !connected },
          ]}
        />
      </div>
    </div>
  );
}

/**
 * A control that looks like one button but has separate parts: the settings (gear) on the left, the main action
 * in the middle, and, while the feature is on, a power button on the right that turns it off.
 */
function SplitControl({
  className,
  settingsTitle,
  onSettings,
  label,
  title,
  onMain,
  mainDisabled,
  powerTitle,
  onPower,
  powerDisabled,
}: {
  className: string;
  settingsTitle: string;
  onSettings: () => void;
  label: string;
  title?: string;
  /** Without it the middle part only shows the state */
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
      <button type="button" className="split-part split-settings" title={settingsTitle} aria-label={settingsTitle} onClick={onSettings}>
        <Icon name="settings" size={14} />
      </button>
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
 * The backend (ComfyUI in WSL): gear → install / uninstall screen; middle → install or start; power → stop.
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
      settingsTitle="Backend: install / uninstall"
      onSettings={onOpen}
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

/** ComfyUI connection: gear → connection settings; middle → connect; power → disconnect */
function ComfyControl({ comfy, onOpen, onToggle }: { comfy: ComfyState; onOpen: () => void; onToggle: () => void }) {
  const connected = comfy.status === "connected";
  return (
    <SplitControl
      className={comfy.status}
      settingsTitle="ComfyUI connection settings"
      onSettings={onOpen}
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
