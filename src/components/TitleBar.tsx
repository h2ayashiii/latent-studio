import { KIND_LABELS } from "../defaults";
import type { Project, ProjectKind } from "../types";
import type { ComfyState } from "../lib/useComfy";
import { isBusy, isInstalled, PHASE_LABELS, type BackendStatus } from "../lib/backend";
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

const PILL_LABELS: Record<ComfyState["status"], string> = {
  disconnected: "Not connected (simulated)",
  connecting: "Connecting...",
  connected: "ComfyUI connected",
  error: "Connection failed",
};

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
          <BackendLamp
            status={props.backend}
            onOpen={props.onOpenBackend}
            onStart={props.onStartBackend}
            onStop={props.onStopBackend}
          />
        )}
        <button
          type="button"
          className={`backend-pill ${comfy.status}`}
          title={comfy.message || comfy.url}
          onClick={props.onOpenConnection}
        >
          <span className="dot" />
          {PILL_LABELS[comfy.status]}
        </button>
        <button
          type="button"
          className="launch-button"
          disabled={comfy.status === "connecting"}
          title={connected ? `Disconnect from ${comfy.url}` : `Connect to ${comfy.url}`}
          onClick={props.onConnectToggle}
        >
          <Icon name={connected ? "stop" : "rocket"} size={15} />
          {connected ? "Disconnect" : "Connect"}
        </button>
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
 * The backend lamp: red when ComfyUI is not installed in WSL (click to install), green when it is (click to start or
 * stop), yellow while busy. The gear next to it opens the install / uninstall screen.
 */
function BackendLamp({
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
  if (!isInstalled(phase)) {
    const label = phase === "unsupported" ? "Backend: Not available" : phase === "settingUp" ? "Backend: Installing..." : "Install backend";
    return (
      <button
        type="button"
        className={`backend-pill backend-${phase}`}
        title={status.message || "Install ComfyUI in a WSL container"}
        onClick={onOpen}
      >
        <span className="dot" />
        {label}
      </button>
    );
  }
  const busy = isBusy(phase);
  const pill = (onClick?: () => void) => (
    <button
      type="button"
      className={`backend-pill backend-installed backend-${phase}`}
      disabled={busy}
      title={busy ? status.message : phase === "running" ? "ComfyUI is running" : "ComfyUI is installed. Click to start it."}
      onClick={onClick}
    >
      <span className="dot" />
      Backend: {PHASE_LABELS[phase]}
    </button>
  );
  return (
    <div className="backend-lamp">
      {phase === "running" ? (
        <Menu align="right" trigger={(open) => pill(open)} items={[{ label: "Stop ComfyUI", onSelect: onStop }]} />
      ) : (
        pill(onStart)
      )}
      <IconButton icon="settings" title="Backend: install / uninstall" onClick={onOpen} />
    </div>
  );
}
