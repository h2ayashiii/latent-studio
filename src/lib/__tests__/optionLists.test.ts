import { describe, expect, it } from "vitest";
import { SAMPLERS, SCHEDULERS } from "../../defaults";
import { combinedModelOptions, ensureOption, formatAlgorithmLabel, getOptionLists, sortOptionsDesc } from "../optionLists";
import type { ComfyOptions } from "../useComfy";

describe("optionLists", () => {
  it("formats sampler and scheduler identifiers without underscores and with consistent casing", () => {
    expect(formatAlgorithmLabel("euler_ancestral", SAMPLERS)).toBe("Euler Ancestral");
    expect(formatAlgorithmLabel("dpmpp_2m_sde_gpu", SAMPLERS)).toBe("DPM++ 2M SDE GPU");
    expect(formatAlgorithmLabel("res_multistep_cfg_pp", SAMPLERS)).toBe("RES Multistep CFG++");
    expect(formatAlgorithmLabel("linear_quadratic", SCHEDULERS)).toBe("Linear Quadratic");
    expect(formatAlgorithmLabel("kl_optimal", SCHEDULERS)).toBe("KL Optimal");
  });

  it("sorts samplers and schedulers in alphabetical descending order", () => {
    const offline = getOptionLists(null);
    const samplerLabels = offline.samplers.map((o) => o.label);
    const schedulerLabels = offline.schedulers.map((o) => o.label);
    expect(samplerLabels).toEqual(sortOptionsDesc(offline.samplers).map((o) => o.label));
    expect(schedulerLabels).toEqual(sortOptionsDesc(offline.schedulers).map((o) => o.label));
    expect(samplerLabels[0]).toBe("UniPC");
    expect(schedulerLabels[0]).toBe("Simple");
  });

  it("formats and sorts ComfyUI-provided samplers and schedulers in descending order", () => {
    const mockOptions: ComfyOptions = {
      checkpoints: [],
      diffusionModels: ["Anima/anima-preview2.safetensors"],
      textEncoders: ["qwen_3_06b_base.safetensors"],
      clipTypes: ["stable_diffusion", "krea2", "moss_image"],
      weightDtypes: ["default", "fp8_e4m3fn"],
      clipDevices: ["default", "cpu"],
      vaes: ["qwen_image_vae.safetensors"],
      upscaleModels: [],
      samplers: ["euler", "dpmpp_2m_sde_gpu", "res_multistep"],
      schedulers: ["beta", "linear_quadratic", "normal"],
      loras: [],
      embeddings: [],
      controlNets: [],
      preprocessors: [],
      ipAdapterPresets: [],
      ipAdapterWeightTypes: [],
      detectors: [],
      sams: [],
      layerDiffuseConfigs: [],
      nodes: {
        AIO_Preprocessor: false,
        IPAdapterAdvanced: false,
        FaceDetailer: false,
        UltralyticsDetectorProvider: false,
        LayeredDiffusionApply: false,
      },
    };
    const lists = getOptionLists(mockOptions);
    expect(lists.samplers).toEqual([
      { value: "res_multistep", label: "RES Multistep" },
      { value: "euler", label: "Euler" },
      { value: "dpmpp_2m_sde_gpu", label: "DPM++ 2M SDE GPU" },
    ]);
    expect(lists.schedulers).toEqual([
      { value: "normal", label: "Normal" },
      { value: "linear_quadratic", label: "Linear Quadratic" },
      { value: "beta", label: "Beta" },
    ]);
    expect(lists.diffusionModels).toEqual([
      { value: "Anima/anima-preview2.safetensors", label: "Anima/anima-preview2" },
    ]);
    expect(lists.textEncoders).toEqual([
      { value: "", label: "Default (from model)" },
      { value: "qwen_3_06b_base.safetensors", label: "qwen_3_06b_base" },
    ]);
    expect(lists.animaTextEncoders).toEqual([
      { value: "qwen_3_06b_base.safetensors", label: "qwen_3_06b_base" },
    ]);
    expect(lists.clipTypes).toEqual([
      { value: "stable_diffusion", label: "Stable Diffusion / Anima" },
      { value: "krea2", label: "Krea 2" },
      { value: "moss_image", label: "MOSS-Image" },
    ]);
    expect(lists.animaVaes).toEqual([
      { value: "qwen_image_vae.safetensors", label: "qwen_image_vae" },
    ]);
    expect(lists.weightDtypes).toEqual([
      { value: "default", label: "Default" },
      { value: "fp8_e4m3fn", label: "FP8 (e4m3fn)" },
    ]);
    expect(lists.clipDevices).toEqual([
      { value: "default", label: "Default (GPU)" },
      { value: "cpu", label: "CPU" },
    ]);
    const combined = combinedModelOptions(lists);
    expect(combined).toEqual([
      {
        value: "diffusion_models:Anima/anima-preview2.safetensors",
        label: "Anima/anima-preview2",
        group: "Diffusion Models (Anima / Krea 2 / MOSS)",
      },
    ]);
    expect(ensureOption(combined, "diffusion_models:missing.safetensors").at(-1)).toEqual({
      value: "diffusion_models:missing.safetensors",
      label: "missing (not found)",
    });
  });
});
