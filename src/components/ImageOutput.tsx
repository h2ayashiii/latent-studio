import type { GeneratedImage, GenerationProgress } from "../types";
import { SAMPLERS } from "../defaults";
import { ZoomImage } from "./ZoomImage";

interface Props {
  outputs: GeneratedImage[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  progress: GenerationProgress | null;
  previewUrl: string | null;
  /** Right click on the image shown */
  onImageMenu?: (image: GeneratedImage, e: React.MouseEvent) => void;
}

export function ImageOutput({ outputs, selectedId, onSelect, progress, previewUrl, onImageMenu }: Props) {
  const selected = outputs.find((o) => o.id === selectedId) ?? outputs[0];

  return (
    <div className="image-output">
      <div className="image-stage fit">
        {progress && previewUrl ? (
          <img src={previewUrl} alt="Preview" className="live-preview" />
        ) : selected ? (
          <ZoomImage src={selected.url} alt="Generated" onContextMenu={(e) => onImageMenu?.(selected, e)} />
        ) : (
          !progress && <div className="empty-hint">Generated images appear here</div>
        )}
        {progress && (
          <div className="progress-overlay">
            <div className="progress-label">
              {progress.label}
              {progress.total > 1 ? ` ${progress.current}/${progress.total}` : ""}
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${(progress.current / progress.total) * 100}%` }} />
            </div>
          </div>
        )}
      </div>

      {outputs.length > 1 && (
        <div className="output-strip">
          {outputs.map((o) => (
            <img
              key={o.id}
              src={o.url}
              alt=""
              className={o.id === selected?.id ? "selected" : ""}
              onClick={() => onSelect(o.id)}
            />
          ))}
        </div>
      )}

      {selected && (
        <div className="image-info">
          <span>
            {selected.width}×{selected.height}
          </span>
          <span>
            Seed {selected.seed}
            {outputs.length > 1 && selected.params.batchSize > 1 ? ` #${selected.batchIndex + 1}` : ""}
          </span>
          <span>{SAMPLERS.find((s) => s.value === selected.params.sampler)?.label}</span>
          <span>{selected.params.steps} steps</span>
          <span>CFG {selected.params.cfg}</span>
        </div>
      )}
    </div>
  );
}
