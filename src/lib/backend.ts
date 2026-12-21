import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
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

export interface BackendSettings {
  /** null: the default folder (`defaultModelsDir`) */
  modelsDir: string | null;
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
  /** The wslc session the backend runs in (null: wslc's default session) */
  session: string | null;
  /** A setup ran (it may be out of date): there is something to uninstall */
  hasSetup: boolean;
  outputDir: string;
  /** The output folder the running ComfyUI saves to (mounted when it started) */
  mountedOutputDir: string | null;
  /** The models folder in use: the chosen one or the default */
  modelsDir: string;
  defaultModelsDir: string;
  /** The models folder the running ComfyUI reads (mounted when it started) */
  mountedModelsDir: string | null;
  logs: string[];
}

export type CheckStatus = "ok" | "warning" | "error" | "info";

/** One line of the requirements check before setup */
export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

/** A folder in the backend's volumes (src-tauri/src/backend/plan.rs, STORAGE_FOLDERS) */
export interface FolderUsage {
  id: string;
  bytes: number;
  /** Downloaded or sent again when needed, so it can be emptied */
  removable: boolean;
}

export interface StorageUsage {
  folders: FolderUsage[];
  /** What the wslc session's storage (its VHD) takes on the Windows disk */
  diskBytes: number | null;
  diskPath: string | null;
}

/** Installed: ComfyUI is set up in WSL (it can start) */
export function isInstalled(phase: BackendPhase) {
  return phase !== "unsupported" && phase !== "needsSetup" && phase !== "settingUp";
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

const logListeners = new Set<() => void>();
let logSnapshot: string[] = [];
let logBuffer: string[] = [];
let logRaf = 0;

function emitLogs() {
  logRaf = 0;
  logSnapshot = logBuffer.slice();
  for (const l of logListeners) l();
}

function scheduleLogEmit() {
  if (logRaf) return;
  if (typeof requestAnimationFrame === "function") {
    logRaf = requestAnimationFrame(emitLogs);
  } else {
    emitLogs();
  }
}

function pushBackendLog(line: string) {
  if (logBuffer.length >= MAX_LOG_LINES) {
    logBuffer = logBuffer.slice(-MAX_LOG_LINES + 1);
  }
  logBuffer.push(line);
  scheduleLogEmit();
}

function setBackendLogs(lines: string[]) {
  logBuffer = lines.length > MAX_LOG_LINES ? lines.slice(-MAX_LOG_LINES) : [...lines];
  if (logRaf && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(logRaf);
    logRaf = 0;
  }
  emitLogs();
}

function subscribeBackendLogs(listener: () => void) {
  logListeners.add(listener);
  return () => {
    logListeners.delete(listener);
  };
}

function getBackendLogsSnapshot() {
  return logSnapshot;
}

/** Subscribes to the backend log lines without re-rendering the root App component */
export function useBackendLogs(): string[] {
  return useSyncExternalStore(subscribeBackendLogs, getBackendLogsSnapshot);
}

/** The backend state and its actions. `available` is false outside the Tauri app. */
export function useBackend() {
  const available = isTauri();
  const [info, setInfo] = useState<BackendInfo | null>(null);

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    const unlisten = [
      listen<BackendStatus>("backend-status", (e) => setInfo((i) => (i ? { ...i, status: e.payload } : i))),
      listen<string>("backend-log", (e) => pushBackendLog(e.payload)),
    ];
    void invoke<BackendInfo>("backend_info")
      .then((i) => {
        if (cancelled) return;
        setInfo(i);
        setBackendLogs(i.logs);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      for (const u of unlisten) void u.then((f) => f());
    };
  }, [available]);

  const saveSettings = useCallback(async (settings: BackendSettings) => {
    const i = await invoke<BackendInfo>("backend_save_settings", { settings });
    keepBusy(i);
  }, []);

  const keepBusy = (i: BackendInfo) =>
    setInfo((old) => ({ ...i, status: old && isBusy(old.status.phase) ? old.status : i.status }));

  const setModelsDir = useCallback(async (path: string | null) => {
    keepBusy(await invoke<BackendInfo>("backend_set_models_dir", { path }));
  }, []);

  const reload = useCallback(async () => {
    keepBusy(await invoke<BackendInfo>("backend_info"));
  }, []);

  // Stable functions: dialogs use them in effects, and a new function on each render would run them again
  const actions = useMemo(
    () => ({
      checks: (torch: TorchVariant) => invoke<Check[]>("backend_checks", { torch }),
      versions: () => invoke<string[]>("backend_comfyui_versions"),
      openModels: () => invoke<void>("backend_open_models"),
      setup: () => invoke<void>("backend_setup"),
      cancelSetup: () => invoke<void>("backend_cancel_setup"),
      start: () => invoke<string>("backend_start"),
      stop: () => invoke<void>("backend_stop"),
      remove: () => invoke<void>("backend_remove"),
      storageUsage: () => invoke<StorageUsage>("backend_storage_usage"),
      cleanStorage: (ids: string[]) => invoke<StorageUsage>("backend_clean_storage", { ids }),
      openOutput: () => invoke<void>("backend_open_output"),
      clearLogs: () => setBackendLogs([]),
    }),
    [],
  );

  return { available, info, saveSettings, setModelsDir, reload, ...actions };
}

export type Backend = ReturnType<typeof useBackend>;
