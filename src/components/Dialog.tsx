import { useEffect, type ReactNode } from "react";
import { IconButton } from "./Controls";

interface Props {
  title: string;
  /** Accessible label for the dialog (defaults to `title`) */
  ariaLabel?: string;
  /** Extra class name(s) applied alongside `dialog` */
  className?: string;
  onClose: () => void;
  children: ReactNode;
}

/** Modal dialog shell with header, close button, Escape key and backdrop click handling */
export function Dialog({ title, ariaLabel, className, onClose, children }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={className ? `dialog ${className}` : "dialog"} role="dialog" aria-label={ariaLabel ?? title}>
        <div className="dialog-header">
          <span>{title}</span>
          <IconButton icon="close" title="Close" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}
