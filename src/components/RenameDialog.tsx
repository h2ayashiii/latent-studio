import { useEffect, useRef, useState } from "react";

interface Props {
  title: string;
  initialValue: string;
  suffix?: string;
  detail?: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}

/** Modal dialog to rename a file (e.g. a model file while keeping its extension) */
export function RenameDialog({ title, initialValue, suffix, detail, onConfirm, onCancel }: Props) {
  const [name, setName] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const trimmed = name.trim();
  const canSave = trimmed.length > 0 && !/[\\/]/.test(trimmed) && !trimmed.startsWith(".");

  const submit = () => {
    if (canSave) onConfirm(trimmed);
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog close-dialog" role="dialog" aria-label={title}>
        <div className="dialog-header">
          <span>{title}</span>
        </div>
        <div className="name-format-row">
          <input
            ref={inputRef}
            className="text-input"
            value={name}
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {suffix && <span className="muted small">{suffix}</span>}
        </div>
        {detail && <p className="muted small">{detail}</p>}
        <div className="dialog-actions">
          <span className="spacer" />
          <button type="button" className="secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary-button" disabled={!canSave} onClick={submit}>
            Rename
          </button>
        </div>
      </div>
    </div>
  );
}
