import { describe, expect, it } from "vitest";
import { baseModels, filterModels, formatSize, kindCounts, modelTitle, sortModels, triggerWords, type ModelEntry, type ModelInfo } from "../models";

function entry(kind: string, comfyName: string, info: Partial<ModelInfo> | null = null): ModelEntry {
  return {
    kind,
    comfyName,
    fileName: comfyName.split("/").pop()!,
    path: `/m/${comfyName}`,
    size: 1,
    modified: 0,
    sha256: null,
    autoV2: null,
    civitai: null,
    hasThumbnail: false,
    user: null,
    info: info && {
      source: "civitai",
      modelId: 1,
      versionId: 2,
      modelName: null,
      versionName: null,
      modelType: null,
      baseModel: null,
      trainedWords: [],
      tags: [],
      nsfw: false,
      author: null,
      description: null,
      url: null,
      ...info,
    },
  };
}

const entries = [
  entry("checkpoints", "SDXL/juggernaut.safetensors", { modelName: "Juggernaut XL", baseModel: "SDXL 1.0" }),
  entry("loras", "detail.safetensors", { modelName: "Detail Tweaker", baseModel: "SD 1.5", trainedWords: ["add_detail"] }),
  entry("loras", "style/anime.safetensors"),
  entry("vae", "sdxl_vae.safetensors"),
];

describe("model filters", () => {
  it("searches names, paths and trigger words", () => {
    const names = (query: string) => filterModels(entries, { kind: null, query, baseModel: null, info: "all" }).map((e) => e.comfyName);
    expect(names("juggernaut")).toEqual(["SDXL/juggernaut.safetensors"]);
    expect(names("sdxl")).toEqual(["SDXL/juggernaut.safetensors", "sdxl_vae.safetensors"]);
    expect(names("ADD_DETAIL")).toEqual(["detail.safetensors"]);
    expect(names("style anime")).toEqual(["style/anime.safetensors"]);
    expect(names("anime detail")).toEqual([]);
  });

  it("filters by kind, base model and info", () => {
    expect(filterModels(entries, { kind: "loras", query: "", baseModel: null, info: "all" })).toHaveLength(2);
    expect(filterModels(entries, { kind: null, query: "", baseModel: "SD 1.5", info: "all" })).toHaveLength(1);
    expect(filterModels(entries, { kind: "loras", query: "", baseModel: null, info: "withoutInfo" })).toHaveLength(1);
  });

  it("sorts by name, size and modified time", () => {
    const list = [
      { ...entry("loras", "b.safetensors"), size: 300, modified: 10 },
      { ...entry("loras", "a.safetensors"), size: 100, modified: 30 },
      { ...entry("loras", "c.safetensors"), size: 200, modified: 20 },
    ];
    expect(sortModels(list, "name-asc").map((e) => e.fileName)).toEqual(["a.safetensors", "b.safetensors", "c.safetensors"]);
    expect(sortModels(list, "name-desc").map((e) => e.fileName)).toEqual(["c.safetensors", "b.safetensors", "a.safetensors"]);
    expect(sortModels(list, "size-desc").map((e) => e.fileName)).toEqual(["b.safetensors", "c.safetensors", "a.safetensors"]);
    expect(sortModels(list, "size-asc").map((e) => e.fileName)).toEqual(["a.safetensors", "c.safetensors", "b.safetensors"]);
    expect(sortModels(list, "modified-desc").map((e) => e.fileName)).toEqual(["a.safetensors", "c.safetensors", "b.safetensors"]);
    expect(sortModels(list, "modified-asc").map((e) => e.fileName)).toEqual(["b.safetensors", "c.safetensors", "a.safetensors"]);
  });

  it("summarizes", () => {
    expect(baseModels(entries)).toEqual(["SD 1.5", "SDXL 1.0"]);
    expect(kindCounts(entries)).toEqual([["checkpoints", 1], ["loras", 2], ["vae", 1]]);
    expect(modelTitle(entries[2])).toBe("anime");
    expect(modelTitle(entries[0])).toBe("Juggernaut XL");
    expect(formatSize(6_938_041_000)).toBe("6.46 GB");
    expect(formatSize(151_000_000)).toBe("144.0 MB");
  });
});

describe("the user's info", () => {
  it("names the model, replaces the trigger words and is searched", () => {
    const e = { ...entry("loras", "a/b.safetensors", { modelName: "Civitai name", trainedWords: ["cw"] }) };
    expect(triggerWords(e)).toEqual(["cw"]);
    e.user = { title: "Mine", trainedWords: ["uw"], notes: "for faces" };
    expect(modelTitle(e)).toBe("Mine");
    expect(triggerWords(e)).toEqual(["uw"]);
    const filter = { kind: null, query: "faces", baseModel: null, info: "all" as const };
    expect(filterModels([e], filter)).toHaveLength(1);
  });
});
