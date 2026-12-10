import type { GeneratedImage, GenerationProgress } from "../types";
import { SAMPLERS } from "../defaults";

interface Props {
  outputs: GeneratedImage[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  progress: GenerationProgress | null;
  previewUrl: string | null;
  fitToView: boolean;
  gridView: boolean;
}

export function ImageOutput({ outputs, selectedId, onSelect, progress, previewUrl, fitToView, gridView }: Props) {
  const selected = outputs.find((o) => o.id === selectedId) ?? outputs[0];
  const showGrid = gridView && outputs.length > 1;

  return (
    <div className="image-output">
      <div className={`image-stage ${fitToView ? "fit" : "actual"}`}>
        {progress && previewUrl ? (
          <img src={previewUrl} alt="Preview" className="live-preview" />
        ) : showGrid ? (
          <div className="image-grid">
            {outputs.map((o) => (
              <img key={o.id} src={o.url} alt="" onClick={() => onSelect(o.id)} />
            ))}
          </div>
        ) : selected ? (
          <img src={selected.url} alt="Generated" />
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

      {outputs.length > 1 && !showGrid && (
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
