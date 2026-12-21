import { useCallback, useEffect, useRef, useState } from "react";
import { ComfyClient } from "./comfy/client";
import { ComfyConnection } from "./comfy/connection";
import { defaultTransport } from "./comfy/transport";
import type { OptionalNode } from "./comfy/nodes";

export { OPTIONAL_NODES, type OptionalNode } from "./comfy/nodes";

export const DEFAULT_COMFY_URL = "http://127.0.0.1:8188";
const URL_STORAGE_KEY = "latent-studio.comfyUrl";

export interface ComfyOptions {
  checkpoints: string[];
  diffusionModels: string[];
  textEncoders: string[];
  clipTypes: string[];
  weightDtypes: string[];
  clipDevices: string[];
  vaes: string[];
  upscaleModels: string[];
  samplers: string[];
  schedulers: string[];
  loras: string[];
  embeddings: string[];
  controlNets: string[];
  /** comfyui_controlnet_aux's preprocessors (empty without it) */
  preprocessors: string[];
  ipAdapterPresets: string[];
  ipAdapterWeightTypes: string[];
  /** Impact Subpack's Ultralytics models (bbox/..., segm/...) */
  detectors: string[];
  sams: string[];
  layerDiffuseConfigs: string[];
  /** Node classes of custom nodes that ComfyUI has */
  nodes: Record<OptionalNode, boolean>;
}



export type ComfyStatus = "disconnected" | "connecting" | "connected" | "error";

export interface ComfyState {
  status: ComfyStatus;
  url: string;
  /** Error message, or the ComfyUI version and device when connected */
  message: string;
  options: ComfyOptions | null;
  connection: ComfyConnection | null;
}

async function loadOptions(client: ComfyClient): Promise<ComfyOptions> {
  const [checkpoints, vaes, upscaleModels, samplers, schedulers, loras, embeddings] = await Promise.all([
    client.comboOptions("CheckpointLoaderSimple", "ckpt_name"),
    client.comboOptions("VAELoader", "vae_name"),
    client.comboOptions("UpscaleModelLoader", "model_name"),
    client.comboOptions("KSampler", "sampler_name"),
    client.comboOptions("KSampler", "scheduler"),
    client.comboOptions("LoraLoader", "lora_name"),
    client.embeddings(),
  ]);
  const [unet, clip, controlNets, aio, ipLoader, ipAdvanced, faceDetailer, detector, sam, layer] = await Promise.all([
    client.nodeCombos("UNETLoader", ["unet_name", "weight_dtype"]),
    client.nodeCombos("CLIPLoader", ["clip_name", "type", "device"]),
    client.comboOptions("ControlNetLoader", "control_net_name"),
    client.nodeCombos("AIO_Preprocessor", ["preprocessor"]),
    client.nodeCombos("IPAdapterUnifiedLoader", ["preset"]),
    client.nodeCombos("IPAdapterAdvanced", ["weight_type"]),
    client.nodeCombos("FaceDetailer", []),
    client.nodeCombos("UltralyticsDetectorProvider", ["model_name"]),
    client.nodeCombos("SAMLoader", ["model_name"]),
    client.nodeCombos("LayeredDiffusionApply", ["config"]),
  ]);
  return {
    checkpoints,
    diffusionModels: unet.combos.unet_name,
    textEncoders: clip.combos.clip_name,
    clipTypes: clip.combos.type,
    weightDtypes: unet.combos.weight_dtype,
    clipDevices: clip.combos.device,
    vaes,
    upscaleModels,
    samplers,
    schedulers,
    loras,
    embeddings,
    controlNets,
    preprocessors: aio.combos.preprocessor,
    ipAdapterPresets: ipLoader.combos.preset,
    ipAdapterWeightTypes: ipAdvanced.combos.weight_type,
    detectors: detector.combos.model_name,
    sams: sam.combos.model_name,
    layerDiffuseConfigs: layer.combos.config,
    nodes: {
      AIO_Preprocessor: aio.present,
      IPAdapterAdvanced: ipAdvanced.present && ipLoader.present,
      FaceDetailer: faceDetailer.present,
      UltralyticsDetectorProvider: detector.present,
      LayeredDiffusionApply: layer.present,
    },
  };
}

/** Connection to ComfyUI: connect, disconnect, and the model lists it offers */
export function useComfy() {
  const [state, setState] = useState<ComfyState>(() => ({
    status: "disconnected",
    url: localStorage.getItem(URL_STORAGE_KEY) ?? DEFAULT_COMFY_URL,
    message: "",
    options: null,
    connection: null,
  }));
  const connectionRef = useRef<ComfyConnection | null>(null);
  const attemptRef = useRef(0);

  const disconnect = useCallback(() => {
    attemptRef.current += 1;
    const connection = connectionRef.current;
    connectionRef.current = null;
    if (connection) connection.onClose = null;
    connection?.close();
    setState((s) => ({ ...s, status: "disconnected", message: "", connection: null }));
  }, []);

  const connect = useCallback(async (url: string, { quiet = false } = {}) => {
    const attempt = ++attemptRef.current;
    const prev = connectionRef.current;
    connectionRef.current = null;
    if (prev) prev.onClose = null;
    prev?.close();
    try {
      localStorage.setItem(URL_STORAGE_KEY, url);
    } catch {
      // ignore storage errors
    }
    setState((s) => ({ ...s, url, status: "connecting", message: "" }));
    try {
      const client = new ComfyClient(url, defaultTransport());
      const stats = await client.systemStats();
      if (attemptRef.current !== attempt) return;
      const options = await loadOptions(client);
      if (attemptRef.current !== attempt) return;
      const connection = new ComfyConnection(client);
      await connection.connect();
      if (attemptRef.current !== attempt) {
        connection.close();
        return;
      }
      connection.onClose = (reason) => {
        if (connectionRef.current !== connection) return;
        connectionRef.current = null;
        setState((s) => ({ ...s, status: "error", message: `Connection lost: ${reason ?? "closed"}`, connection: null }));
      };
      connectionRef.current = connection;
      const device = stats.devices[0]?.name ?? "";
      setState({
        url,
        status: "connected",
        message: [`ComfyUI ${stats.system.comfyui_version ?? ""}`.trim(), device].filter(Boolean).join(" · "),
        options,
        connection,
      });
    } catch (e) {
      if (attemptRef.current !== attempt) return;
      setState((s) => ({
        ...s,
        status: quiet ? "disconnected" : "error",
        message: e instanceof Error ? e.message : String(e),
        connection: null,
      }));
    }
  }, []);

  /** Reloads the model lists, e.g. after adding files to the model folder */
  const refreshOptions = useCallback(async () => {
    const connection = connectionRef.current;
    if (!connection) return;
    const options = await loadOptions(connection.client);
    if (connectionRef.current !== connection) return;
    setState((s) => ({ ...s, options }));
  }, []);

  useEffect(() => {
    // Try the saved address on startup without showing an error when nothing is running
    void connect(state.url, { quiet: true });
    return () => {
      attemptRef.current += 1;
      const connection = connectionRef.current;
      connectionRef.current = null;
      if (connection) connection.onClose = null;
      connection?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { state, connect, disconnect, refreshOptions };
}
