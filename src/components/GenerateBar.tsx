import type { GenerationProgress } from "../types";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  progress: GenerationProgress | null;
  fitToView: boolean;
  repeat: boolean;
  gridView: boolean;
  onGenerate: () => void;
  onCancel: () => void;
  onToggleFit: () => void;
  onToggleRepeat: () => void;
  onToggleGrid: () => void;
}

export function GenerateBar(props: Props) {
  const running = props.progress !== null;
  return (
    <div className="generate-bar">
      <div className="generate-bar-inner">
        <IconButton
          icon="zoom"
          title={props.fitToView ? "Show actual size" : "Fit to view"}
          active={!props.fitToView}
          onClick={props.onToggleFit}
        />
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
          icon="repeat"
          title="Generate repeatedly until cancelled"
          active={props.repeat}
          onClick={props.onToggleRepeat}
        />
        <IconButton icon="grid" title="Show batch as grid" active={props.gridView} onClick={props.onToggleGrid} />
      </div>
    </div>
  );
}
