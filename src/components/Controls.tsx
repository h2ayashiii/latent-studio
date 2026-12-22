import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Option } from "../defaults";
import { Icon, type IconName } from "./Icon";

export function Panel({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`panel ${className ?? ""}`}>
      <header className="panel-header">
        <span>{title}</span>
        <span className="panel-header-rule" />
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`card ${className ?? ""}`}>{children}</div>;
}

export function IconButton({
  icon,
  title,
  onClick,
  disabled,
  active,
  size = 16,
  className,
}: {
  icon: IconName;
  title: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${active ? "active" : ""} ${className ?? ""}`}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Select({
  value,
  options,
  onChange,
  placeholder,
}: {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const groups = useMemo(() => {
    if (!options.some((o) => o.group)) return null;
    const out: { name: string | undefined; items: Option[] }[] = [];
    for (const o of options) {
      const last = out[out.length - 1];
      if (last && last.name === o.group) last.items.push(o);
      else out.push({ name: o.group, items: [o] });
    }
    return out;
  }, [options]);
  return (
    <div className="select">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {placeholder !== undefined && (
          <option value="" disabled hidden>
            {placeholder}
          </option>
        )}
        {groups
          ? groups.map((g, i) =>
              g.name ? (
                <optgroup key={`${g.name}-${i}`} label={g.name}>
                  {g.items.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ) : (
                g.items.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))
              ),
            )
          : options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
      </select>
      <Icon name="chevronDown" className="select-chevron" />
    </div>
  );
}

function clamp(value: number, min?: number, max?: number) {
  if (min !== undefined && value < min) return min;
  if (max !== undefined && value > max) return max;
  return value;
}

/** Number input with up/down buttons. `compact` stacks the buttons vertically. */
export function NumberBox({
  value,
  onChange,
  min,
  max,
  step = 1,
  decimals = 0,
  compact,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  decimals?: number;
  compact?: boolean;
}) {
  const [text, setText] = useState(value.toFixed(decimals));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(value.toFixed(decimals));
  }, [value, decimals]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    if (Number.isFinite(parsed)) {
      const next = clamp(Number(parsed.toFixed(decimals)), min, max);
      onChange(next);
      setText(next.toFixed(decimals));
    } else {
      setText(value.toFixed(decimals));
    }
  };

  const nudge = (direction: 1 | -1) => {
    const trimmed = text.trim();
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    const base = focused.current && Number.isFinite(parsed) ? parsed : value;
    const next = clamp(Number((base + direction * step).toFixed(decimals)), min, max);
    onChange(next);
    setText(next.toFixed(decimals));
  };

  return (
    <div className={`number-box ${compact ? "compact" : ""}`}>
      <input
        inputMode="decimal"
        value={text}
        onFocus={() => (focused.current = true)}
        onBlur={(e) => {
          focused.current = false;
          commit(e.target.value);
        }}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
          if (e.key === "ArrowUp") {
            e.preventDefault();
            nudge(1);
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            nudge(-1);
          }
        }}
      />
      <div className="number-box-buttons">
        <button type="button" tabIndex={-1} aria-label="Increase" onClick={() => nudge(1)}>
          <Icon name="chevronUp" size={compact ? 11 : 15} />
        </button>
        <button type="button" tabIndex={-1} aria-label="Decrease" onClick={() => nudge(-1)}>
          <Icon name="chevronDown" size={compact ? 11 : 15} />
        </button>
      </div>
    </div>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
}: {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
}) {
  return (
    <div className="slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="slider-value">{value.toFixed(2)}</span>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  title,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      className={`toggle ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-thumb" />
    </button>
  );
}

/** A dropdown menu opened by a trigger button. Closes on outside click. */
export function Menu({
  trigger,
  items,
  align = "left",
}: {
  trigger: (open: () => void) => ReactNode;
  items: { label: string; hint?: string; onSelect: () => void; onRemove?: () => void; divider?: boolean; disabled?: boolean }[];
  align?: "left" | "right";
}) {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setIsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setIsOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  return (
    <div className="menu-anchor" ref={ref}>
      {trigger(() => setIsOpen((v) => !v))}
      {isOpen && (
        <div className={`menu ${align}`} role="menu">
          {items.map((item) => (
            <div key={`${item.label}-${item.hint ?? ""}`}>
              {item.divider && <div className="menu-separator" />}
              <div className="menu-item-row">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={item.disabled}
                  onClick={() => {
                    setIsOpen(false);
                    item.onSelect();
                  }}
                >
                  <span>{item.label}</span>
                  {item.hint && <span className="menu-hint">{item.hint}</span>}
                </button>
                {item.onRemove && (
                  <button
                    type="button"
                    className="menu-item-remove"
                    title="Remove"
                    aria-label={`Remove ${item.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      item.onRemove!();
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field-row">
      <label>{label}</label>
      <div className="field-control">{children}</div>
    </div>
  );
}
