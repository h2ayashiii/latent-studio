import { useEffect, useRef } from "react";

interface Props {
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Confirmation dialog for destructive actions (delete images, folders, models, empty Output) */
export function ConfirmDialog({ title, message, detail, confirmLabel, onConfirm, onCancel }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => cancelRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog close-dialog" role="alertdialog" aria-label={title}>
        <div className="dialog-header">
          <span>{title}</span>
        </div>
        <p className="close-dialog-text">{message}</p>
        {detail && <p className="muted small">{detail}</p>}
        <div className="dialog-actions">
          <span className="spacer" />
          <button type="button" className="secondary-button" ref={cancelRef} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="danger-button" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
