import { describe, expect, it } from "vitest";
import { saveName } from "../imageActions";
import type { GalleryItem } from "../gallery";

const item = (patch: Partial<GalleryItem>): GalleryItem => ({
  id: "x",
  path: null,
  file: null,
  url: "blob:x",
  width: 8,
  height: 8,
  size: null,
  createdAt: 0,
  kind: null,
  params: null,
  expanded: null,
  recalled: null,
  source: "none",
  prompt: "",
  negativePrompt: "",
  model: "",
  seed: null,
  favorite: false,
  ...patch,
});

describe("saveName", () => {
  it("offers the file's own name without its folders", () => {
    expect(saveName(item({ path: "LatentStudio/2026-12-12/2026-12-12_10-00-00_42.png" }))).toBe(
      "2026-12-12_10-00-00_42.png",
    );
    expect(saveName(item({ file: "C:\\Users\\a\\Documents\\LatentStudio\\Output\\img.webp" }))).toBe("img.webp");
  });

  it("names unsaved images after the seed and the image type", () => {
    expect(saveName(item({ seed: 7 }), "image/jpeg")).toBe("seed-7.jpg");
    expect(saveName(item({}))).toBe("image.png");
  });
});
