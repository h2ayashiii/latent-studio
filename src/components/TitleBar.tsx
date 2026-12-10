import { KIND_LABELS } from "../defaults";
import type { Project, ProjectKind } from "../types";
import type { BackendStatus } from "../lib/backend";
import { IconButton, Menu } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  projects: Project[];
  activeId: string;
  backend: BackendStatus;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: (kind: ProjectKind) => void;
}

export function TitleBar({ projects, activeId, backend, onSelect, onClose, onAdd }: Props) {
  return (
    <div className="title-bar">
      <div className="tabs" role="tablist">
        {projects.map((p) => (
          <div
            key={p.id}
            role="tab"
            aria-selected={p.id === activeId}
            className={`tab ${p.id === activeId ? "active" : ""}`}
            onClick={() => onSelect(p.id)}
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
                  onClose(p.id);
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
            onSelect: () => onAdd(kind),
          }))}
        />
      </div>
      <div className="title-actions">
        <div className={`backend-pill ${backend.state}`} title={backend.message}>
          <span className="dot" />
          {backend.label}
        </div>
        <button type="button" className="launch-button" disabled title="Start the backend (planned)">
          <Icon name="rocket" size={15} />
          Launch
        </button>
        <IconButton icon="list" title="Queue (planned)" disabled />
        <IconButton icon="help" title="Help (planned)" disabled />
        <IconButton icon="more" title="Menu (planned)" disabled />
      </div>
    </div>
  );
}
