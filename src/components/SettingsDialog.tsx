import { useEffect, useState } from "react";
import type { Backend } from "../lib/backend";
import type { Gallery } from "../lib/gallery";
import type { Models } from "../lib/models";
import type { ComfyState } from "../lib/useComfy";
import { Dialog } from "./Dialog";
import { BackendSettingsTab } from "./settings/BackendSettingsTab";
import { ComfySettingsTab, runtimeOf } from "./settings/ComfySettingsTab";
import { ImagesSettingsTab } from "./settings/ImagesSettingsTab";
import { ModelsSettingsTab } from "./settings/ModelsSettingsTab";

export type SettingsTab = "comfyui" | "models" | "images" | "backend";

interface Props {
  initialTab?: SettingsTab;
  comfy: ComfyState;
  onConnectComfy: (url: string) => void;
  onDisconnectComfy: () => void;
  onRefreshComfy: () => void;
  backend: Backend;
  models: Models;
  gallery: Gallery;
  onRestartBackend: () => Promise<void>;
  /** The models folder changed: list the models again */
  onModelsDirChanged: () => void;
  onClose: () => void;
  notify: (kind: "error" | "info", message: string) => void;
}

const TAB_LABELS: Record<SettingsTab, string> = {
  comfyui: "ComfyUI",
  models: "Models",
  images: "Images",
  backend: "Backend",
};

/** Unified application settings dialog organized by tabs */
export function SettingsDialog({
  initialTab = "comfyui",
  comfy,
  onConnectComfy,
  onDisconnectComfy,
  onRefreshComfy,
  backend,
  models,
  gallery,
  onRestartBackend,
  onModelsDirChanged,
  onClose,
  notify,
}: Props) {
  const hasBackend = Boolean(backend.info);
  const hasModels = hasBackend || models.available;
  const tabs: SettingsTab[] = [
    "comfyui",
    ...(hasModels ? (["models"] as const) : []),
    "images",
    ...(hasBackend ? (["backend"] as const) : []),
  ];

  const [selectedTab, setSelectedTab] = useState<SettingsTab>(tabs.includes(initialTab) ? initialTab : tabs[0]);
  const activeTab = tabs.includes(selectedTab) ? selectedTab : tabs[0];

  // The runtime settings ComfyUI started with, kept while the dialog stays open across tab switches
  const [startedWith, setStartedWith] = useState<string | null>(null);
  const phase = backend.info?.status.phase;
  const currentRuntime = backend.info ? JSON.stringify(runtimeOf(backend.info.settings)) : null;
  useEffect(() => {
    if (phase === "running") setStartedWith((s) => s ?? currentRuntime);
    else setStartedWith(null);
    // Only the settings at the moment it starts running count
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  return (
    <Dialog title="Settings" className="settings-dialog" onClose={onClose}>
      <div className="settings-tabs" role="tablist" aria-label="Settings sections">
        {tabs.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`settings-tab-${tab}`}
            aria-selected={activeTab === tab}
            aria-controls={`settings-panel-${tab}`}
            className={activeTab === tab ? "settings-tab active" : "settings-tab"}
            onClick={() => setSelectedTab(tab)}
          >
            {TAB_LABELS[tab]}
          </button>
        ))}
      </div>

      <div
        id={`settings-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`settings-tab-${activeTab}`}
        className="settings-panel"
      >
        {activeTab === "comfyui" && (
          <ComfySettingsTab
            comfy={comfy}
            onConnect={onConnectComfy}
            onDisconnect={onDisconnectComfy}
            onRefreshComfy={onRefreshComfy}
            backend={backend}
            startedWith={startedWith}
            onStartedWithChange={setStartedWith}
            onRestartBackend={onRestartBackend}
            notify={notify}
          />
        )}
        {activeTab === "models" && (
          <ModelsSettingsTab
            backend={backend}
            models={models}
            onRestartBackend={onRestartBackend}
            onModelsDirChanged={onModelsDirChanged}
            notify={notify}
          />
        )}
        {activeTab === "images" && (
          <ImagesSettingsTab
            gallery={gallery}
            backend={backend}
            onRestartBackend={onRestartBackend}
            notify={notify}
          />
        )}
        {activeTab === "backend" && <BackendSettingsTab backend={backend} notify={notify} />}
      </div>
    </Dialog>
  );
}
