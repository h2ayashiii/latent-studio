import { invoke, isTauri } from "@tauri-apps/api/core";

export type BackendState = "notConfigured" | "stopped" | "starting" | "running" | "browserPreview";

export interface BackendStatus {
  state: BackendState;
  url: string | null;
  message: string;
  label: string;
}

const LABELS: Record<BackendState, string> = {
  notConfigured: "Backend not set up",
  stopped: "Backend stopped",
  starting: "Backend starting",
  running: "Backend running",
  browserPreview: "Browser preview",
};

export const INITIAL_BACKEND_STATUS: BackendStatus = {
  state: "notConfigured",
  url: null,
  message: "",
  label: LABELS.notConfigured,
};

/** Asks the Rust side for the backend state. Outside Tauri (plain browser) there is no backend. */
export async function fetchBackendStatus(): Promise<BackendStatus> {
  if (!isTauri()) {
    return {
      state: "browserPreview",
      url: null,
      message: "Running in a browser without Tauri. Generation is simulated.",
      label: LABELS.browserPreview,
    };
  }
  const status = await invoke<Omit<BackendStatus, "label">>("backend_status");
  return { ...status, label: LABELS[status.state] };
}
