import type { GenerationProgress } from "../types";
import { IconButton } from "./Controls";
import { Icon } from "./Icon";

interface Props {
  progress: GenerationProgress | null;
  onGenerate: () => void;
  /** Generates once with every step of the Steps list turned on; undefined when the list is empty */
  onGenerateAllSteps?: () => void;
  /** The tooltip of the all-steps button */
  allStepsTitle: string;
  onCancel: () => void;
}

export function GenerateBar(props: Props) {
  const running = props.progress !== null;
  return (
    <div className="generate-bar">
      <div className="generate-bar-inner">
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
      </div>
    </div>
  );
}
