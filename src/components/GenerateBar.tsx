import type { GenerationProgress } from "../types";
import { IconButton, NumberBox } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  progress: GenerationProgress | null;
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
  const running = props.progress !== null;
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
        {running ? (
          <button type="button" className="generate-button cancel" onClick={props.onCancel}>
            <Icon name="stop" size={14} />
            Cancel
          </button>
        ) : (
          <button type="button" className="generate-button" onClick={props.onGenerate}>
            Generate Image
          </button>
        )}
        <IconButton
          icon="rocket"
          title={props.allStepsTitle}
          disabled={running || !props.onGenerateAllSteps}
          onClick={props.onGenerateAllSteps}
        />
        <IconButton icon="list" title="Queue" onClick={props.onOpenQueue} />
      </div>
    </div>
  );
}
