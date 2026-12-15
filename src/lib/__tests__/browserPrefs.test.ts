import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_IMAGES_FILTER,
  DEFAULT_IMAGES_SORT,
  DEFAULT_MODELS_FILTER,
  DEFAULT_MODELS_SORT,
  loadImagesFilter,
  loadImagesSort,
  loadModelsFilter,
  loadModelsSort,
  loadUserSizePresets,
  saveImagesFilter,
  saveImagesSort,
  saveModelsFilter,
  saveModelsSort,
  saveUserSizePresets,
} from "../browserPrefs";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

describe("browserPrefs", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
    });
  });

  it("returns defaults when nothing is stored", () => {
    expect(loadImagesFilter()).toBe(DEFAULT_IMAGES_FILTER);
    expect(loadImagesSort()).toBe(DEFAULT_IMAGES_SORT);
    expect(loadModelsFilter()).toBe(DEFAULT_MODELS_FILTER);
    expect(loadModelsSort()).toBe(DEFAULT_MODELS_SORT);
    expect(loadUserSizePresets()).toEqual([]);
  });

  it("persists and loads Images and Models filter and sort preferences", () => {
    saveImagesFilter("model:sdxl");
    saveImagesSort("steps-desc");
    saveModelsFilter("base:SDXL 1.0");
    saveModelsSort("size-desc");

    expect(loadImagesFilter()).toBe("model:sdxl");
    expect(loadImagesSort()).toBe("steps-desc");
    expect(loadModelsFilter()).toBe("base:SDXL 1.0");
    expect(loadModelsSort()).toBe("size-desc");
  });

  it("falls back to default sort when stored sort value is invalid", () => {
    localStorage.setItem("latent-studio.images.sort", "invalid-sort");
    localStorage.setItem("latent-studio.models.sort", "invalid-sort");

    expect(loadImagesSort()).toBe(DEFAULT_IMAGES_SORT);
    expect(loadModelsSort()).toBe(DEFAULT_MODELS_SORT);
  });

  it("persists and validates user size presets", () => {
    saveUserSizePresets([
      { width: 960, height: 1280 },
      { width: 1280, height: 720 },
    ]);
    expect(loadUserSizePresets()).toEqual([
      { width: 960, height: 1280 },
      { width: 1280, height: 720 },
    ]);

    localStorage.setItem(
      "latent-studio.sizePresets",
      JSON.stringify([
        { width: 960, height: 1280 },
        { width: 960, height: 1280 },
        { width: 10, height: 10 },
      ]),
    );
    expect(loadUserSizePresets()).toEqual([{ width: 960, height: 1280 }]);
  });
});
