import { useLayoutEffect, useRef, useState } from "react";
import { KIND_LABELS } from "../defaults";
import type { Project, ProjectKind } from "../types";
import { IconButton, Menu } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  projects: Project[];
  activeId: string;
  runningProjectId: string | null;
  queuedProjectIds: string[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: (kind: ProjectKind) => void;
  onReorder: (fromId: string, toId: string, position: "before" | "after") => void;
}

const PROJECT_TAB_DRAG_TYPE = "application/x-latent-studio-project-tab";

/**
 * The projects as vertical tabs at the left edge of the Generate view, with the text turned sideways.
 * The tabs shrink (and cut their names) when they do not fit, so the column never scrolls.
 */
/** Below this height per tab the tabs drop the type label and the close buttons of inactive tabs */
const COMPACT_TAB_HEIGHT = 96;

export function ProjectTabs({
  projects,
  activeId,
  runningProjectId,
  queuedProjectIds,
  onSelect,
  onClose,
  onAdd,
  onReorder,
}: Props) {
  const navRef = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: "before" | "after" } | null>(null);
  const count = projects.length;

  // The room per tab comes from the column's height (set by the window), not from the tabs, so it does not flip
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const style = getComputedStyle(nav);
      const gap = parseFloat(style.rowGap) || 0;
      const add = nav.lastElementChild instanceof HTMLElement ? nav.lastElementChild.offsetHeight : 0;
      const room = nav.clientHeight - (parseFloat(style.paddingTop) || 0) - add - gap - gap * (count - 1);
      setCompact(room / count < COMPACT_TAB_HEIGHT);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [count]);

  const clearDrag = () => {
    setDraggedId(null);
    setDropTarget(null);
  };

  return (
    <nav className={`project-tabs ${compact ? "compact" : ""}`} aria-label="Projects" ref={navRef}>
      <div
        className="project-tab-list"
        role="tablist"
        aria-orientation="vertical"
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
        }}
      >
        {projects.map((p) => {
          const dropClass =
            dropTarget?.id === p.id && draggedId !== p.id ? `drop-${dropTarget.position}` : "";
          const isRunning = runningProjectId === p.id;
          const isQueued = queuedProjectIds.includes(p.id);
          const statusClass = isRunning ? "running" : isQueued ? "queued" : "";
          return (
            <div
              key={p.id}
              role="tab"
              aria-selected={p.id === activeId}
              className={`project-tab ${p.id === activeId ? "active" : ""} ${statusClass} ${draggedId === p.id ? "dragging" : ""} ${dropClass}`}
              title={`${p.name} (${KIND_LABELS[p.kind]})${isRunning ? " — Generating" : isQueued ? " — Queued" : ""}`}
              draggable={projects.length > 1}
              onClick={() => onSelect(p.id)}
              onAuxClick={(e) => {
                // Middle click closes, as in browsers
                if (e.button === 1 && projects.length > 1) onClose(p.id);
              }}
              onDragStart={(e) => {
                e.dataTransfer.setData(PROJECT_TAB_DRAG_TYPE, p.id);
                e.dataTransfer.effectAllowed = "move";
                setDraggedId(p.id);
              }}
              onDragOver={(e) => {
                if (!draggedId && !e.dataTransfer.types.includes(PROJECT_TAB_DRAG_TYPE)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const rect = e.currentTarget.getBoundingClientRect();
                const position: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                setDropTarget((prev) =>
                  prev?.id === p.id && prev.position === position ? prev : { id: p.id, position },
                );
              }}
              onDrop={(e) => {
                const sourceId = e.dataTransfer.getData(PROJECT_TAB_DRAG_TYPE) || draggedId;
                if (!sourceId) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const position: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                if (sourceId !== p.id) onReorder(sourceId, p.id, position);
                clearDrag();
              }}
              onDragEnd={clearDrag}
            >
              {(isRunning || isQueued) && (
                <span className="tab-status" aria-label={isRunning ? "Generating" : "Queued"} />
              )}
              <span className="project-tab-text">
                <span className="tab-name">{p.name}</span>
                <span className="tab-kind">{p.kind === "imageToImage" ? "i2i" : "t2i"}</span>
              </span>
              {projects.length > 1 && (
                <button
                  type="button"
                  className="tab-close"
                  aria-label={`Close ${p.name}`}
                  title="Close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(p.id);
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <Menu
        trigger={(open) => <IconButton icon="plus" title="New project" onClick={open} />}
        items={(Object.keys(KIND_LABELS) as ProjectKind[]).map((kind) => ({
          label: KIND_LABELS[kind],
          onSelect: () => onAdd(kind),
        }))}
      />
    </nav>
  );
}
