import { describe, expect, it } from "vitest";
import { createDefaultParams } from "../../defaults";
import {
  a1111Parameters,
  applyItemMeta,
  checkFolderFormat,
  checkNameFormat,
  DEFAULT_NAME_FORMAT,
  filenamePrefix,
  formatFileName,
  filterItems,
  formatFolder,
  imageModels,
  itemFromFile,
  itemFromSummary,
  mergeRecalledParams,
  metadataFor,
  paramsFromMetadata,
  parseParametersText,
  sortItems,
  type GalleryFile,
} from "../gallery";

function file(patch: Partial<GalleryFile>): GalleryFile {
  return {
    path: "LatentStudio/2026-12-10/img_00001_.png",
    file: "/out/LatentStudio/2026-12-10/img_00001_.png",
    size: 100,
    modified: 1000,
    width: 1024,
    height: 768,
    latentStudio: null,
    parameters: null,
    comfyGraph: false,
    comfyTexts: [],
    ...patch,
  };
}

describe("metadata", () => {
  it("round-trips the parameters without the input image data", () => {
    const params = {
      ...createDefaultParams("imageToImage"),
      prompt: "a cat",
      seed: 42,
      inputImage: { name: "in.png", url: "data:image/png;base64,AAAA", width: 8, height: 8, outputPath: "a/in.png" },
    };
    const meta = JSON.parse(JSON.stringify(metadataFor("imageToImage", params))) as Record<string, unknown>;
    expect(JSON.stringify(meta)).not.toContain("base64");
    const back = paramsFromMetadata(meta)!;
    expect(back.kind).toBe("imageToImage");
    expect(back.params.prompt).toBe("a cat");
    expect(back.params.seed).toBe(42);
    expect(back.params.inputImage).toEqual({ name: "in.png", url: "", width: 8, height: 8, outputPath: "a/in.png" });
  });

  it("fills missing or malformed values with defaults", () => {
    const back = paramsFromMetadata({ version: 1, kind: "textToImage", params: { steps: "x", cfg: 7, modules: 3 } })!;
    expect(back.params.cfg).toBe(7);
    expect(back.params.steps).toBe(createDefaultParams("textToImage").steps);
    expect(Array.isArray(back.params.modules)).toBe(true);
    expect(paramsFromMetadata({ version: 1 })).toBeNull();
  });
});

describe("A1111 parameters text", () => {
  it("reads prompt, negative prompt and settings", () => {
    const text =
      "masterpiece, a cat\nsitting\nNegative prompt: lowres, bad hands\n" +
      'Steps: 28, Sampler: DPM++ 2M Karras, CFG scale: 6.5, Seed: 1234, Size: 832x1216, Model hash: abc, Model: myModel, Denoising strength: 0.4, Clip skip: 2, Lora hashes: "a: 1, b: 2"';
    const p = parseParametersText(text);
    expect(p.prompt).toBe("masterpiece, a cat\nsitting");
    expect(p.negativePrompt).toBe("lowres, bad hands");
    expect(p).toMatchObject({
      steps: 28,
      sampler: "dpmpp_2m",
      scheduler: "karras",
      cfg: 6.5,
      seed: 1234,
      width: 832,
      height: 1216,
      model: "myModel",
      denoise: 0.4,
      clipSkip: 2,
    });
  });

  it("handles text without settings and newer schedule types", () => {
    expect(parseParametersText("just a prompt")).toEqual({ prompt: "just a prompt", negativePrompt: "" });
    const p = parseParametersText("x\nSteps: 20, Sampler: Euler a, Schedule type: Exponential");
    expect(p.scheduler).toBe("exponential");
    expect(p.sampler).toBe("euler_ancestral");
    expect(parseParametersText("x\nSteps: 20, Sampler: Unknown").sampler).toBeUndefined();
  });
});

describe("gallery items", () => {
  it("reads each kind of file", () => {
    const ours = itemFromFile(
      file({ latentStudio: metadataFor("textToImage", { ...createDefaultParams("textToImage"), prompt: "cat", seed: 7 }) }),
    );
    expect(ours).toMatchObject({ source: "latentStudio", prompt: "cat", seed: 7, kind: "textToImage" });
    expect(ours.params?.inputImage).toBeNull();

    const other = itemFromFile(file({ parameters: "dog\nSteps: 20, Seed: 5", comfyGraph: true }));
    expect(other).toMatchObject({ source: "parameters", prompt: "dog", seed: 5, params: null });

    const graph = itemFromFile(file({ comfyGraph: true, comfyTexts: ["bird", "blurry"] }));
    expect(graph).toMatchObject({ source: "comfyui", prompt: "bird", negativePrompt: "blurry", recalled: null });
    expect(itemFromFile(file({})).source).toBe("none");
  });

  it("filters by all words and by source", () => {
    const items = [
      itemFromFile(file({ path: "a.png", parameters: "red cat\nSteps: 20, Seed: 11" })),
      itemFromFile(file({ path: "b.png", comfyGraph: true, comfyTexts: ["blue cat"] })),
    ];
    expect(filterItems(items, "cat").map((i) => i.path)).toEqual(["a.png", "b.png"]);
    expect(filterItems(items, "cat red").map((i) => i.path)).toEqual(["a.png"]);
    expect(filterItems(items, "11").map((i) => i.path)).toEqual(["a.png"]);
    expect(filterItems(items, "b.png").map((i) => i.path)).toEqual(["b.png"]);
    expect(filterItems(items, "", "comfyui").map((i) => i.path)).toEqual(["b.png"]);
  });

  it("names the day folder in local time", () => {
    expect(filenamePrefix(new Date(2026, 0, 5, 23, 59))).toBe("Output/img");
    expect(filenamePrefix(new Date(2026, 0, 5, 23, 59), "Output/{date}")).toBe("Output/2026-01-05/img");
  });
});

describe("file name format", () => {
  it("fills in the variables", () => {
    const date = new Date(2026, 11, 11, 9, 5, 7);
    expect(formatFileName("{date}_{time}_{seed}", { seed: 42, modelHash: "b899d188a1", date })).toBe(
      "2026-12-11_09-05-07_42",
    );
    expect(formatFileName(" {model_hash}-{seed} ", { seed: 1, modelHash: null, date })).toBe("unknown-1");
    expect(
      formatFileName("{model}_{prompt}_{width}x{height}", {
        seed: 1,
        modelHash: null,
        date,
        prompt: "# note\n(masterpiece:1.2), a cat <lora:detail:0.5>,\nin a garden, at night, with a very long tail",
        model: "SDXL\\juggernaut.safetensors",
        width: 832,
        height: 1216,
      }),
    ).toBe("juggernaut_masterpiece a cat in a garden at night w_832x1216");
    expect(formatFileName("{prompt}", { seed: 1, modelHash: null, date })).toBe("no-prompt");
  });

  it("names folders with the folder format", () => {
    const date = new Date(2026, 0, 5);
    expect(filenamePrefix(date, "{year}/{month}")).toBe("2026/01/img");
    expect(formatFolder("{date} a:b", date)).toBe("2026-01-05 a_b");
    expect(checkFolderFormat("{year}/{month}/{day}")).toBeNull();
    expect(checkFolderFormat("{year}//x")).not.toBeNull();
    expect(checkFolderFormat("../x")).not.toBeNull();
    expect(checkFolderFormat("{seed}")).toContain("Unknown");
  });

  it("writes A1111 style parameters", () => {
    const params = {
      ...createDefaultParams("textToImage"),
      model: "SDXL/juggernaut.safetensors",
      sampler: "dpmpp_2m",
      scheduler: "karras",
      steps: 30,
      cfg: 6,
      seed: 42,
      width: 832,
      height: 1216,
      clipSkip: 2,
    };
    params.modules = params.modules.map((m) => (m.type === "hiresFix" ? { ...m, enabled: true } : m));
    const text = a1111Parameters(
      "textToImage",
      params,
      { prompt: "# c\na cat, <lora:x:0.5>", negativePrompt: "blurry" },
      "b899d188a1",
    );
    expect(text.split("\n")[0]).toBe("a cat, <lora:x:0.5>");
    expect(text).toContain("Negative prompt: blurry");
    // Reads back with the app's own A1111 reader
    const back = parseParametersText(text);
    expect(back).toMatchObject({
      prompt: "a cat, <lora:x:0.5>",
      negativePrompt: "blurry",
      steps: 30,
      cfg: 6,
      seed: 42,
      width: 832,
      height: 1216,
      clipSkip: 2,
      model: "juggernaut",
      sampler: "dpmpp_2m",
      scheduler: "karras",
    });
    expect(text).toContain("Model hash: b899d188a1");
    expect(text).toContain("Hires upscale: 1.5");
  });

  it("reads settings from a ComfyUI graph", () => {
    const item = itemFromFile(
      file({
        path: "c.png",
        comfyGraph: true,
        comfyTexts: ["x"],
        comfyParams: {
          prompt: "a cat",
          negativePrompt: "blurry",
          seed: "5",
          steps: "bad",
          clipSkip: 2,
          sampler: "dpmpp_2m_sde_gpu",
          scheduler: "linear_quadratic",
        },
      }),
    );
    expect(item.source).toBe("comfyui");
    expect(item.recalled).toEqual({
      prompt: "a cat",
      negativePrompt: "blurry",
      seed: 5,
      clipSkip: 2,
      sampler: "dpmpp_2m_sde_gpu",
      scheduler: "linear_quadratic",
    });
    expect(item.prompt).toBe("a cat");
  });

  it("filters by model and sorts by size, steps and cfg", () => {
    const a = itemFromFile(
      file({ path: "a.png", size: 300, modified: 3000, parameters: "cat\nSteps: 20, CFG scale: 7, Model: alpha" }),
    );
    const b = itemFromFile(
      file({ path: "b.png", size: 100, modified: 2000, parameters: "dog\nSteps: 40, CFG scale: 5, Model: beta" }),
    );
    const c = itemFromFile(file({ path: "c.png", size: 200, modified: 1000 }));
    const list = [a, b, c];
    expect(imageModels(list)).toEqual(["alpha", "beta"]);
    expect(filterItems(list, "", "all", false, "beta").map((i) => i.path)).toEqual(["b.png"]);
    expect(sortItems(list, "size-desc").map((i) => i.path)).toEqual(["a.png", "c.png", "b.png"]);
    expect(sortItems(list, "size-asc").map((i) => i.path)).toEqual(["b.png", "c.png", "a.png"]);
    expect(sortItems(list, "steps-desc").map((i) => i.path)).toEqual(["b.png", "a.png", "c.png"]);
    expect(sortItems(list, "steps-asc").map((i) => i.path)).toEqual(["a.png", "b.png", "c.png"]);
    expect(sortItems(list, "cfg-desc").map((i) => i.path)).toEqual(["a.png", "b.png", "c.png"]);
    expect(sortItems(list, "cfg-asc").map((i) => i.path)).toEqual(["b.png", "a.png", "c.png"]);
  });

  it("converts lightweight summaries and hydrates full metadata on demand", () => {
    const summaryItem = itemFromSummary({
      path: "Output/a.png",
      file: "/out/Output/a.png",
      size: 1234,
      modified: 5000,
      favorite: true,
      width: 512,
      height: 768,
      source: "parameters",
      kind: null,
      prompt: "a blue cat",
      negativePrompt: "blurry",
      model: "sdxl",
      seed: 42,
      steps: 28,
      cfg: 6.5,
      hasParams: true,
    });
    expect(summaryItem.detailsLoaded).toBe(false);
    expect(summaryItem.hasParams).toBe(true);
    expect(summaryItem.steps).toBe(28);
    expect(summaryItem.cfg).toBe(6.5);
    expect(filterItems([summaryItem], "blue sdxl 42")).toHaveLength(1);
    expect(sortItems([summaryItem], "steps-desc")[0].path).toBe("Output/a.png");

    const hydrated = applyItemMeta(summaryItem, {
      width: 512,
      height: 768,
      latentStudio: null,
      parameters: "a blue cat\nNegative prompt: blurry\nSteps: 28, CFG scale: 6.5, Seed: 42, Model: sdxl",
      comfyGraph: false,
      comfyTexts: [],
    });
    expect(hydrated.detailsLoaded).toBe(true);
    expect(hydrated.recalled?.steps).toBe(28);
    expect(hydrated.recalled?.cfg).toBe(6.5);
    expect(hydrated.favorite).toBe(true);
  });

  it("checks the format", () => {
    expect(checkNameFormat(DEFAULT_NAME_FORMAT)).toBeNull();
    expect(checkNameFormat("img_{model_hash}")).toBeNull();
    expect(checkNameFormat("")).not.toBeNull();
    expect(checkNameFormat("{model}_{prompt}_{width}x{height}")).toBeNull();
    expect(checkNameFormat("{nope}")).toContain("Unknown");
    expect(checkNameFormat("{seed")).not.toBeNull();
    expect(checkNameFormat("seed}")).not.toBeNull();
  });

  it("recalls Anima graph parameters and omits CLIP Skip from Anima A1111 metadata", () => {
    const item = itemFromFile(
      file({
        path: "anima.png",
        comfyGraph: true,
        comfyTexts: ["1girl"],
        comfyParams: {
          workflow: "anima",
          model: "Krea2/krea2_turbo_fp8_scaled.safetensors",
          textEncoder: "qwen3vl_4b_fp8_scaled.safetensors",
          clipType: "krea2",
          vae: "qwen_image_vae.safetensors",
          weightDtype: "fp8_e4m3fn",
          clipDevice: "cpu",
          prompt: "1girl",
          negativePrompt: "blurry",
          sampler: "er_sde",
          scheduler: "simple",
          steps: 30,
          cfg: 4,
        },
      }),
    );
    expect(item.recalled).toMatchObject({
      workflow: "anima",
      model: "Krea2/krea2_turbo_fp8_scaled.safetensors",
      textEncoder: "qwen3vl_4b_fp8_scaled.safetensors",
      clipType: "krea2",
      vae: "qwen_image_vae.safetensors",
      weightDtype: "fp8_e4m3fn",
      clipDevice: "cpu",
      sampler: "er_sde",
      scheduler: "simple",
    });

    const animaText = a1111Parameters(
      "textToImage",
      {
        ...createDefaultParams("textToImage"),
        workflow: "anima",
        model: "Anima/anima-preview2.safetensors",
        clipSkip: 2,
      },
      { prompt: "1girl", negativePrompt: "" },
      null,
    );
    expect(animaText).not.toContain("Clip skip");
  });

  it("resets architecture-specific fields when recalling external images across SD/SDXL and diffusion workflows", () => {
    const animaBase = {
      ...createDefaultParams("textToImage"),
      workflow: "anima",
      model: "Anima/anima-preview2.safetensors",
      textEncoder: "qwen_3_06b_base.safetensors",
      clipType: "krea2",
      vae: "qwen_image_vae.safetensors",
      weightDtype: "fp8_e4m3fn",
      clipDevice: "cpu",
    };
    const toSd = mergeRecalledParams(animaBase, { model: "sdxl.safetensors", steps: 25 }, [
      "Anima/anima-preview2.safetensors",
    ]);
    expect(toSd.workflow).toBe("auto");
    expect(toSd.model).toBe("sdxl.safetensors");
    expect(toSd.textEncoder).toBe("");
    expect(toSd.vae).toBe("");
    expect(toSd.clipType).toBe("stable_diffusion");
    expect(toSd.weightDtype).toBe("default");
    expect(toSd.clipDevice).toBe("default");

    const sdBase = {
      ...createDefaultParams("textToImage"),
      workflow: "auto",
      model: "sdxl.safetensors",
      vae: "sdxl_vae.safetensors",
    };
    const toDiffusion = mergeRecalledParams(sdBase, {
      workflow: "anima",
      model: "krea2_fp8.safetensors",
      textEncoder: "qwen3vl_4b.safetensors",
    });
    expect(toDiffusion.workflow).toBe("anima");
    expect(toDiffusion.vae).toBe("");
    expect(toDiffusion.clipType).toBe("krea2");

    // Partial recall without model/workflow keeps the active workflow and model fields
    const promptOnly = mergeRecalledParams(animaBase, { prompt: "a forest", steps: 30 });
    expect(promptOnly.workflow).toBe("anima");
    expect(promptOnly.textEncoder).toBe("qwen_3_06b_base.safetensors");
    expect(promptOnly.vae).toBe("qwen_image_vae.safetensors");
  });

  it("rejects unsafe savedImage paths, invalid styles, and empty numeric parameters", () => {
    const raw = {
      version: 1,
      kind: "imageToImage",
      params: {
        ...createDefaultParams("imageToImage"),
        inputImage: { name: "evil.png", outputPath: "../secret.png", width: 512, height: 512 },
        styles: [{ id: "1", name: "valid", prompt: "x", negativePrompt: "" }, { id: "2", prompt: "bad" }],
      },
    };
    const parsed = paramsFromMetadata(raw);
    expect(parsed?.params.inputImage).toEqual({ name: "evil.png", url: "", width: 512, height: 512 });
    expect(parsed?.params.inputImage?.outputPath).toBeUndefined();
    expect(parsed?.params.styles).toHaveLength(1);
    expect(parsed?.params.styles[0].name).toBe("valid");

    const safe = paramsFromMetadata({
      version: 1,
      kind: "imageToImage",
      params: {
        ...createDefaultParams("imageToImage"),
        inputImage: { name: "ok.png", outputPath: "Output/ok.png", width: 512, height: 512 },
      },
    });
    expect(safe?.params.inputImage?.outputPath).toBe("Output/ok.png");

    const a1111 = parseParametersText("a cat\nSteps: 20, CFG scale: 7, Seed: , Denoising strength: ");
    expect(a1111?.steps).toBe(20);
    expect(a1111?.seed).toBeUndefined();
    expect(a1111?.denoise).toBeUndefined();
    expect(a1111?.cfg).toBe(7);
  });
});

