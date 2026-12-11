import { useCallback, useEffect, useState } from "react";
import type { ComfyClient, QueueEntry } from "../lib/comfy/client";
import { METADATA_KEY } from "../lib/gallery";
import { IconButton } from "./Controls";

interface Props {
  /** null while not connected */
  client: ComfyClient | null;
  onClose: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

const REFRESH_MS = 1500;

/** What the queue shows for an entry: the app's parameters when it queued it */
function describe(entry: QueueEntry, ownClientId: string | undefined) {
  const meta = entry.pngInfo?.[METADATA_KEY] as { params?: { prompt?: string; model?: string; seed?: number } } | undefined;
  const params = meta?.params;
  const own = !!ownClientId && entry.clientId === ownClientId;
  if (!params) return { title: `${entry.nodeCount} nodes`, detail: own ? "This app" : "Another client", own };
  const model = (params.model ?? "").replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "");
  return {
    title: params.prompt?.trim().split("\n")[0] || "(empty prompt)",
    detail: [own ? "This app" : "Latent Studio (another window)", model, params.seed !== undefined ? `seed ${params.seed}` : null]
      .filter(Boolean)
      .join(" · "),
    own,
  };
}

/** ComfyUI's queue: what runs, what waits; cancel and remove */
export function QueueDialog({ client, onClose, notify }: Props) {
  const [queue, setQueue] = useState<{ running: QueueEntry[]; pending: QueueEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!client) return;
    try {
      setQueue(await client.queue());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [client]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const act = (action: () => Promise<void>, done: string) =>
    action()
      .then(() => {
        notify("info", done);
        return refresh();
      })
      .catch((e) => notify("error", e instanceof Error ? e.message : String(e)));

  const row = (entry: QueueEntry, running: boolean) => {
    const d = describe(entry, client?.clientId);
    return (
      <div key={entry.promptId} className={`queue-row ${running ? "running" : ""}`}>
        <span className="queue-state">{running ? "Running" : `#${entry.number}`}</span>
        <div className="queue-text">
          <span className="queue-title" title={d.title}>
            {d.title}
          </span>
          <span className="queue-detail">{d.detail}</span>
        </div>
        {running ? (
          <IconButton icon="stop" title="Cancel" onClick={() => client && void act(() => client.interrupt(entry.promptId), "Cancelled")} />
        ) : (
          <IconButton
            icon="trash"
            title="Remove from the queue"
            onClick={() => client && void act(() => client.deleteFromQueue(entry.promptId), "Removed from the queue")}
          />
        )}
      </div>
    );
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog queue-dialog" role="dialog" aria-label="Queue">
        <div className="dialog-header">
          <span>Queue</span>
          <IconButton icon="close" title="Close" onClick={onClose} />
        </div>
        {!client ? (
          <p className="dialog-note">Not connected to ComfyUI. Placeholder generation does not use a queue.</p>
        ) : error ? (
          <p className="dialog-note error-text">{error}</p>
        ) : !queue ? (
          <p className="dialog-note">Loading...</p>
        ) : queue.running.length + queue.pending.length === 0 ? (
          <p className="dialog-note">The queue is empty.</p>
        ) : (
          <div className="queue-list">
            {queue.running.map((e) => row(e, true))}
            {queue.pending.map((e) => row(e, false))}
          </div>
        )}
        {client && queue && queue.pending.length > 0 && (
          <div className="dialog-row queue-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => void act(() => client.clearQueue(), "Cleared the waiting prompts")}
            >
              Clear waiting ({queue.pending.length})
            </button>
          </div>
        )}
        <p className="dialog-note">
          Shows ComfyUI's queue, including prompts from other clients. Repeat and multiple batches queue one prompt at a
          time.
        </p>
      </div>
    </div>
  );
}
