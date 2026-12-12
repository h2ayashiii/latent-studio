import { useLayoutEffect, useRef, useState } from "react";
import { KIND_LABELS } from "../defaults";
import type { Project, ProjectKind } from "../types";
import { IconButton, Menu } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  projects: Project[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: (kind: ProjectKind) => void;
}

/**
 * The projects as vertical tabs at the left edge of the Generate view, with the text turned sideways.
 * The tabs shrink (and cut their names) when they do not fit, so the column never scrolls.
 */
/** Below this height per tab the tabs drop the type label and the close buttons of inactive tabs */
const COMPACT_TAB_HEIGHT = 96;

export function ProjectTabs({ projects, activeId, onSelect, onClose, onAdd }: Props) {
  const navRef = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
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

  return (
    <nav className={`project-tabs ${compact ? "compact" : ""}`} aria-label="Projects" ref={navRef}>
      <div className="project-tab-list" role="tablist" aria-orientation="vertical">
        {projects.map((p) => (
          <div
            key={p.id}
            role="tab"
            aria-selected={p.id === activeId}
            className={`project-tab ${p.id === activeId ? "active" : ""}`}
            title={`${p.name} (${KIND_LABELS[p.kind]})`}
            onClick={() => onSelect(p.id)}
            onAuxClick={(e) => {
              // Middle click closes, as in browsers
              if (e.button === 1 && projects.length > 1) onClose(p.id);
            }}
          >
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
        ))}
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
