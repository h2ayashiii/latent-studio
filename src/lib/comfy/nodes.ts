/** Nodes from custom nodes that the setup installs; another ComfyUI may lack them */
export const OPTIONAL_NODES = {
  AIO_Preprocessor: "comfyui_controlnet_aux",
  IPAdapterAdvanced: "ComfyUI_IPAdapter_plus",
  FaceDetailer: "ComfyUI-Impact-Pack",
  UltralyticsDetectorProvider: "ComfyUI-Impact-Subpack",
  LayeredDiffusionApply: "ComfyUI-layerdiffuse",
} as const;
export type OptionalNode = keyof typeof OPTIONAL_NODES;
