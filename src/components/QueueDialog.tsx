import { useCallback, useEffect, useRef, useState } from "react";
import type { ComfyClient, QueueEntry } from "../lib/comfy/client";
import { METADATA_KEY } from "../lib/gallery";
import type { QueuedGeneration } from "../lib/generationQueue";
import { IconButton } from "./Controls";
import { Dialog } from "./Dialog";

interface Props {
  /** null while not connected */
  client: ComfyClient | null;
  runningJob: QueuedGeneration | null;
  queuedJobs: QueuedGeneration[];
  projectNames: Record<string, string>;
  onCancelRunning: () => void;
  onRemoveQueued: (jobId: string) => void;
  onClearQueued: () => void;
  onClose: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

const REFRESH_MS = 1500;

function shortModelName(model: string): string {
  return model.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^.]+$/, "") ?? "";
}

function describeJob(job: QueuedGeneration, projectNames: Record<string, string>) {
  const projectName = projectNames[job.projectId] ?? job.projectName;
  const promptLine = job.params.prompt.trim().split("\n")[0] || "(empty prompt)";
  const model = shortModelName(job.params.model);
  const title = `${projectName}${job.allSteps ? " (All steps)" : ""} — ${promptLine}`;
  const detail = [
    model,
    `seed ${job.params.seed}`,
    job.params.batches > 1 ? `${job.params.batches} batches` : null,
    job.params.batchSize > 1 ? `batch size ${job.params.batchSize}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return { title, detail };
}

/** What the queue shows for a ComfyUI entry: the app's parameters when it queued it */
function describeComfyEntry(entry: QueueEntry, ownClientId: string | undefined) {
  const meta = entry.pngInfo?.[METADATA_KEY] as { params?: { prompt?: string; model?: string; seed?: number } } | undefined;
  const params = meta?.params;
  const own = !!ownClientId && entry.clientId === ownClientId;
  if (!params) return { title: `${entry.nodeCount} nodes`, detail: own ? "This app" : "Another client", own };
  const model = shortModelName(params.model ?? "");
  return {
    title: params.prompt?.trim().split("\n")[0] || "(empty prompt)",
    detail: [own ? "This app" : "Latent Studio (another window)", model, params.seed !== undefined ? `seed ${params.seed}` : null]
      .filter(Boolean)
      .join(" · "),
    own,
  };
}

/** Generation queue (per-project) and ComfyUI's queue */
export function QueueDialog({
  client,
  runningJob,
  queuedJobs,
  projectNames,
  onCancelRunning,
  onRemoveQueued,
  onClearQueued,
  onClose,
  notify,
}: Props) {
  const [comfyQueue, setComfyQueue] = useState<{ running: QueueEntry[]; pending: QueueEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqGenRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!client) return;
    const gen = ++reqGenRef.current;
    try {
      const next = await client.queue();
      if (reqGenRef.current !== gen) return;
      setComfyQueue(next);
      setError(null);
    } catch (e) {
      if (reqGenRef.current !== gen) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [client]);

  useEffect(() => {
    if (!client) {
      reqGenRef.current += 1;
      setComfyQueue(null);
      setError(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      await refresh();
      if (!cancelled) {
        timer = setTimeout(() => void poll(), REFRESH_MS);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      reqGenRef.current += 1;
      if (timer !== null) clearTimeout(timer);
    };
  }, [client, refresh]);

  const act = (action: () => Promise<void>, done: string) =>
    action()
      .then(() => {
        notify("info", done);
        return refresh();
      })
      .catch((e) => notify("error", e instanceof Error ? e.message : String(e)));

  const jobRow = (job: QueuedGeneration, running: boolean, index: number) => {
    const d = describeJob(job, projectNames);
    return (
      <div key={job.id} className={`queue-row ${running ? "running" : ""}`}>
        <span className="queue-state">{running ? "Running" : `#${index + 1}`}</span>
        <div className="queue-text">
          <span className="queue-title" title={d.title}>
            {d.title}
          </span>
          <span className="queue-detail">{d.detail}</span>
        </div>
        {running ? (
          <IconButton icon="stop" title="Cancel" onClick={onCancelRunning} />
        ) : (
          <IconButton
            icon="trash"
            title="Remove from the queue"
            onClick={() => onRemoveQueued(job.id)}
          />
        )}
      </div>
    );
  };

  const comfyRow = (entry: QueueEntry, running: boolean) => {
    const d = describeComfyEntry(entry, client?.clientId);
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

  const hasAppQueue = runningJob !== null || queuedJobs.length > 0;
  const hasComfyEntries = !!comfyQueue && comfyQueue.running.length + comfyQueue.pending.length > 0;

  return (
    <Dialog title="Queue" className="queue-dialog" onClose={onClose}>
      {hasAppQueue ? (
        <div className="queue-list">
          {runningJob && jobRow(runningJob, true, 0)}
          {queuedJobs.map((job, idx) => jobRow(job, false, idx))}
        </div>
      ) : (
        <p className="dialog-note">The queue is empty.</p>
      )}
      {queuedJobs.length > 0 && (
        <div className="dialog-row queue-actions">
          <button type="button" className="secondary-button" onClick={onClearQueued}>
            Clear waiting ({queuedJobs.length})
          </button>
        </div>
      )}
      {client ? (
        error ? (
          <p className="dialog-note error-text">{error}</p>
        ) : hasComfyEntries ? (
          <>
            <div className="queue-section-title">ComfyUI Queue</div>
            <div className="queue-list">
              {comfyQueue!.running.map((e) => comfyRow(e, true))}
              {comfyQueue!.pending.map((e) => comfyRow(e, false))}
            </div>
            {comfyQueue!.pending.length > 0 && (
              <div className="dialog-row queue-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => void act(() => client.clearQueue(), "Cleared the ComfyUI waiting prompts")}
                >
                  Clear ComfyUI waiting ({comfyQueue!.pending.length})
                </button>
              </div>
            )}
          </>
        ) : null
      ) : (
        <p className="dialog-note">Not connected to ComfyUI. Queued jobs run as placeholder generation.</p>
      )}
      <p className="dialog-note">
        Projects are queued one job at a time. Multiple images within a project use Batch Size and Batches.
      </p>
    </Dialog>
  );
}
