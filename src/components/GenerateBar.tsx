import type { ProjectGenerationStatus } from "../lib/generationQueue";
import { IconButton, NumberBox } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  status: ProjectGenerationStatus;
  queuePosition: number | null;
  queueCount: number;
  batchSize: number;
  batches: number;
  onBatchSizeChange: (batchSize: number) => void;
  onBatchesChange: (batches: number) => void;
  onGenerate: () => void;
  /** Generates once with every step of the Steps list turned on; undefined when the list is empty */
  onGenerateAllSteps?: () => void;
  /** The tooltip of the all-steps button */
  allStepsTitle: string;
  onOpenQueue: () => void;
  onCancel: () => void;
}

export function GenerateBar(props: Props) {
  const busy = props.status !== "idle";
  const queueTitle = props.queueCount > 0 ? `Queue (${props.queueCount} waiting)` : "Queue";
  return (
    <div className="generate-bar">
      <div className="generate-batch">
        <div className="generate-batch-field">
          <label title="Images generated at once in one run">
            Batch Size <Icon name="grid" size={12} />
          </label>
          <NumberBox compact value={props.batchSize} min={1} max={16} onChange={props.onBatchSizeChange} />
        </div>
        <div className="generate-batch-field">
          <label title="Runs queued one after another">
            Batches <Icon name="image" size={12} />
          </label>
          <NumberBox compact value={props.batches} min={1} max={100} onChange={props.onBatchesChange} />
        </div>
      </div>
      <span className="generate-bar-divider" aria-hidden="true" />
      <div className="generate-bar-actions">
        {busy ? (
          <button
            type="button"
            className="generate-button cancel"
            title={props.status === "queued" ? "Remove this project from the queue" : "Cancel generation"}
            onClick={props.onCancel}
          >
            <Icon name="stop" size={14} />
            {props.status === "queued" && props.queuePosition !== null ? `Cancel (#${props.queuePosition})` : "Cancel"}
          </button>
        ) : (
          <button type="button" className="generate-button" onClick={props.onGenerate}>
            Generate Image
          </button>
        )}
        <IconButton
          icon="rocket"
          title={props.allStepsTitle}
          disabled={busy || !props.onGenerateAllSteps}
          onClick={props.onGenerateAllSteps}
        />
        <span className="queue-button-wrap">
          <IconButton icon="list" title={queueTitle} onClick={props.onOpenQueue} />
          {props.queueCount > 0 && <span className="queue-badge">{props.queueCount}</span>}
        </span>
      </div>
    </div>
  );
}
