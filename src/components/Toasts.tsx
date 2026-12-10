export interface Toast {
  id: string;
  kind: "error" | "warning" | "info";
  message: string;
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => onDismiss(t.id)} title="Click to dismiss">
          {t.message}
        </div>
      ))}
    </div>
  );
}
