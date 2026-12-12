import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** ComfyUI in a WSL container, managed by the Rust side (src-tauri/src/backend) */

export type BackendPhase = "unsupported" | "needsSetup" | "settingUp" | "stopped" | "starting" | "running" | "stopping";

export interface BackendStatus {
  phase: BackendPhase;
  message: string;
  url: string | null;
}

export type TorchVariant = "cu130" | "cu126" | "cpu";
export type ModelLayout = "stabilityMatrix" | "comfyui";

export interface BackendSettings {
  modelsDir: string | null;
  modelLayout: ModelLayout;
  port: number;
  gpu: boolean;
  torch: TorchVariant;
  comfyuiVersion: string;
  extraArgs: string;
  autoStart: boolean;
}

export interface BackendInfo {
  status: BackendStatus;
  settings: BackendSettings;
  wslc: string | null;
  dataDir: string;
  outputDir: string;
  /** The output folder the running ComfyUI saves to (mounted when it started) */
  mountedOutputDir: string | null;
  logs: string[];
}

const MAX_LOG_LINES = 3000;

export const PHASE_LABELS: Record<BackendPhase, string> = {
  unsupported: "Not available",
  needsSetup: "Setup needed",
  settingUp: "Setting up...",
  stopped: "Stopped",
  starting: "Starting...",
  running: "Running",
  stopping: "Stopping...",
};

export function isBusy(phase: BackendPhase) {
  return phase === "settingUp" || phase === "starting" || phase === "stopping";
}

/** The backend state, its log, and the actions. `available` is false outside the Tauri app. */
export function useBackend() {
  const available = isTauri();
  const [info, setInfo] = useState<BackendInfo | null>(null);
  const [logs, setLogs] = useState<string[]>([]);

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    const unlisten = [
      listen<BackendStatus>("backend-status", (e) => setInfo((i) => (i ? { ...i, status: e.payload } : i))),
      listen<string>("backend-log", (e) =>
        setLogs((l) => (l.length >= MAX_LOG_LINES ? [...l.slice(-MAX_LOG_LINES + 1), e.payload] : [...l, e.payload])),
      ),
    ];
    void invoke<BackendInfo>("backend_info").then((i) => {
      if (cancelled) return;
      setInfo(i);
      setLogs(i.logs);
    });
    return () => {
      cancelled = true;
      for (const u of unlisten) void u.then((f) => f());
    };
  }, [available]);

  const saveSettings = useCallback(async (settings: BackendSettings) => {
    const i = await invoke<BackendInfo>("backend_save_settings", { settings });
    setInfo((old) => ({ ...i, status: old && isBusy(old.status.phase) ? old.status : i.status }));
  }, []);

  return {
    available,
    info,
    logs,
    saveSettings,
    setup: () => invoke<void>("backend_setup"),
    cancelSetup: () => invoke<void>("backend_cancel_setup"),
    start: () => invoke<string>("backend_start"),
    stop: () => invoke<void>("backend_stop"),
    remove: () => invoke<void>("backend_remove"),
    openOutput: () => invoke<void>("backend_open_output"),
    clearLogs: () => setLogs([]),
  };
}

export type Backend = ReturnType<typeof useBackend>;
