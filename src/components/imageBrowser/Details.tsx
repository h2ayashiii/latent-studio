import { KIND_LABELS, SAMPLERS, SCHEDULERS, STEP_MODULE_LABELS } from "../../defaults";
import { isAnimaWorkflow } from "../../lib/comfy/workflow";
import type { GalleryItem, GallerySource } from "../../lib/gallery";
import { copyImage, saveImageAs } from "../../lib/imageActions";
import { formatSize } from "../../lib/models";
import { formatAlgorithmLabel } from "../../lib/optionLists";
import { revealImage } from "../Gallery";
import type { ImageBrowserProps as Props } from "./types";

export const SOURCE_LABELS: Record<GallerySource, string> = {
  latentStudio: "Latent Studio",
  parameters: "Other tools (A1111 style)",
  comfyui: "ComfyUI graph only",
  none: "No information",
};

function copy(text: string, notify: Props["notify"]) {
  void navigator.clipboard.writeText(text).then(
    () => notify("info", "Copied"),
    () => notify("error", "Could not copy"),
  );
}

export function Details({
  item,
  onFavorite,
  onRename,
  onContextMenu,
  ...props
}: Omit<Props, "gallery" | "onDelete" | "onRename" | "onRestartBackend"> & {
  item: GalleryItem;
  onDelete: () => void;
  onFavorite: (favorite: boolean) => void;
  onRename?: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const p = item.params;
  const r = item.recalled;
  const anima = isAnimaWorkflow(p?.workflow ?? r?.workflow);
  const clipType = p?.clipType ?? r?.clipType;
  const architecture = !anima
    ? null
    : clipType === "krea2"
      ? "Krea 2"
      : clipType === "moss_image"
        ? "MOSS-Image"
        : "Split (FLUX / Anima)";
  const steps = p?.modules.filter((m) => m.enabled).map((m) => {
    if (m.type === "hiresFix") return `HiresFix ×${m.hiresFix.scale} (${m.hiresFix.steps} steps, denoise ${m.hiresFix.denoise})`;
    if (m.type === "upscaler") return `Upscaler ${m.upscaler.model} ×${m.upscaler.scale}`;
    if (m.type === "refiner") return `Refiner ${m.refiner.model} (switch at ${m.refiner.switchAt})`;
    return STEP_MODULE_LABELS[m.type];
  });
  const fields: [string, string | number | null | undefined][] = [
    ["Information", SOURCE_LABELS[item.source]],
    ["Kind", item.kind ? KIND_LABELS[item.kind] : null],
    ["Architecture", architecture],
    ["Model", item.model || null],
    ["Text Encoder", p?.textEncoder || r?.textEncoder],
    ["TE Type", clipType && clipType !== "stable_diffusion" ? clipType : null],
    ["VAE", anima ? p?.vae || r?.vae : p ? p.vae || "From the model" : r?.vae],
    ["Precision", anima && (p?.weightDtype || r?.weightDtype) && (p?.weightDtype || r?.weightDtype) !== "default" ? p?.weightDtype ?? r?.weightDtype : null],
    ["Sampler", p ? formatAlgorithmLabel(p.sampler, SAMPLERS) : r?.sampler ? formatAlgorithmLabel(r.sampler, SAMPLERS) : null],
    ["Scheduler", p ? formatAlgorithmLabel(p.scheduler, SCHEDULERS) : r?.scheduler ? formatAlgorithmLabel(r.scheduler, SCHEDULERS) : null],
    ["Steps", p?.steps ?? r?.steps ?? item.steps],
    ["CFG", p?.cfg ?? r?.cfg ?? item.cfg],
    ["Seed", item.seed],
    ["Generation size", p ? `${p.width}×${p.height}` : r?.width ? `${r.width}×${r.height}` : null],
    ["Denoise", item.kind === "imageToImage" ? p?.denoise : r?.denoise],
    ["CLIP Skip", anima ? null : p?.clipSkip ?? r?.clipSkip],
    ["Input image", p?.inputImage?.name],
    ["Steps after sampling", steps?.length ? steps.join(", ") : null],
    ["Image size", `${item.width}×${item.height}`],
    ["File size", item.size !== null ? formatSize(item.size) : "Not saved (this session only)"],
    ["Created", new Date(item.createdAt).toLocaleString()],
    ["File", item.path],
  ];

  return (
    <div className="model-details">
      <a
        className="image-detail-preview"
        onClick={() => props.onOpen(item)}
        onContextMenu={onContextMenu}
        title="View"
      >
        <img src={item.url} alt="" draggable={false} />
      </a>
      <dl className="model-fields">
        {fields
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {[
        ["Prompt", item.prompt],
        ["Negative prompt", item.negativePrompt],
      ].map(
        ([title, text]) =>
          text && (
            <div key={title} className="image-prompt">
              <div className="model-section-label">
                {item.source === "comfyui" ? `${title} (from the graph)` : title}
                <button type="button" className="link-button small" onClick={() => copy(text, props.notify)}>
                  Copy
                </button>
              </div>
              <div className="image-prompt-text">{text}</div>
            </div>
          ),
      )}
      <div className="detail-actions-section">
        <div className="model-actions">
          <button
            type="button"
            className="primary-button"
            disabled={!item.hasParams && !item.params && !item.recalled}
            onClick={() => (props.onSendToTextToImage ?? props.onUseParameters)(item)}
          >
            Send to Text to Image
          </button>
          <button type="button" className="secondary-button" onClick={() => props.onSendToImageToImage(item)}>
            Send to Image to Image
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={!item.prompt}
            onClick={() => copy(item.prompt, props.notify)}
          >
            Copy positive prompt
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={!item.negativePrompt}
            onClick={() => copy(item.negativePrompt, props.notify)}
          >
            Copy negative prompt
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={item.seed === null}
            onClick={() => copy(String(item.seed), props.notify)}
          >
            Copy seed
          </button>
        </div>
        <div className="detail-actions-divider" />
        <div className="model-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              void saveImageAs(item).then(
                (dest) => dest && props.notify("info", `Saved to ${dest}`),
                (e) => props.notify("error", String(e)),
              )
            }
          >
            Save image as...
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              void copyImage(item).then(
                () => props.notify("info", "Copied the image"),
                (e) => props.notify("error", `Could not copy the image: ${String(e)}`),
              )
            }
          >
            Copy image
          </button>
          {item.path && onRename && (
            <button
              type="button"
              className="secondary-button"
              onClick={onRename}
            >
              Rename with the file name format
            </button>
          )}
          {item.file && (
            <button type="button" className="secondary-button" onClick={() => revealImage(item)}>
              Show in folder
            </button>
          )}
          {item.path && (
            <button
              type="button"
              className={`secondary-button ${item.favorite ? "active" : ""}`}
              onClick={() => onFavorite(!item.favorite)}
            >
              {item.favorite ? "Remove from favorites" : "Add to favorites"}
            </button>
          )}
        </div>
        <div className="detail-actions-divider" />
        <div className="model-actions">
          <button type="button" className="secondary-button danger" onClick={props.onDelete}>
            {item.path ? "Move to the recycle bin" : "Remove"}
          </button>
        </div>
      </div>
    </div>
  );
}
