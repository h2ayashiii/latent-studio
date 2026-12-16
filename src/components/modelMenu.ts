import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ModelEntry } from "../lib/models";
import type { ContextMenuItem } from "./ContextMenu";

/** What a model can be used for in the active project */
export type ModelUse = "model" | "animaModel" | "textEncoder" | "vae" | "prompt" | "negativePrompt";

export function modelUses(entry: ModelEntry): [ModelUse, string][] {
  if (entry.kind === "checkpoints") return [["model", "Use as model"]];
  if (entry.kind === "diffusion_models") return [["animaModel", "Use as Diffusion model"]];
  if (entry.kind === "text_encoders") return [["textEncoder", "Use as Text Encoder"]];
  if (entry.kind === "vae") return [["vae", "Use as VAE"]];
  if (entry.kind === "loras") return [["prompt", "Add to prompt"]];
  if (entry.kind === "embeddings") {
    return [
      ["prompt", "Add to prompt"],
      ["negativePrompt", "Add to negative"],
    ];
  }
  return [];
}

export interface ModelMenuActions {
  busy: boolean;
  onUse: (entry: ModelEntry, use: ModelUse) => void;
  onFetchCivitai: (entry: ModelEntry) => void;
  onHash: (entry: ModelEntry) => void;
  onEditInfo: (entry: ModelEntry) => void;
  onRename: (entry: ModelEntry) => void;
  onDelete: (entry: ModelEntry) => void;
  notify: (kind: "error" | "warning" | "info", message: string) => void;
}

/** Right-click menu for a model card, matching the actions at the bottom of the details panel */
export function modelMenuItems(entry: ModelEntry, actions: ModelMenuActions): ContextMenuItem[] {
  const uses = modelUses(entry);
  const items: (ContextMenuItem | null | false | undefined)[] = [
    ...uses.map(([use, label]) => ({
      label,
      onSelect: () => actions.onUse(entry, use),
    })),
    uses.length > 0 && "separator",
    {
      label: entry.civitai ? "Refresh from Civitai" : "Get info from Civitai",
      disabled: actions.busy,
      onSelect: () => actions.onFetchCivitai(entry),
    },
    !entry.sha256 && {
      label: "Compute hash",
      disabled: actions.busy,
      onSelect: () => actions.onHash(entry),
    },
    {
      label: "Edit info",
      onSelect: () => actions.onEditInfo(entry),
    },
    "separator",
    entry.info?.url
      ? {
          label: "Civitai ↗",
          onSelect: () =>
            openUrl(entry.info!.url!).catch((e) => actions.notify("error", `Could not open the page: ${String(e)}`)),
        }
      : null,
    {
      label: "Show in folder",
      onSelect: () =>
        revealItemInDir(entry.path).catch((e) => actions.notify("error", `Could not show the file: ${String(e)}`)),
    },
    {
      label: "Rename file...",
      onSelect: () => actions.onRename(entry),
    },
    "separator",
    {
      label: "Move to the recycle bin",
      danger: true,
      onSelect: () => actions.onDelete(entry),
    },
  ];
  const list = items.filter((i): i is ContextMenuItem => Boolean(i));
  return list.filter(
    (i, n) => i !== "separator" || (n > 0 && n < list.length - 1 && list[n - 1] !== "separator"),
  );
}
