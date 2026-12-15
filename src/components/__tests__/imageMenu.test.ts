import { describe, expect, it } from "vitest";
import { imageMenuItems } from "../imageMenu";
import type { GalleryItem } from "../../lib/gallery";

const base: GalleryItem = {
  id: "a.png",
  path: "a.png",
  file: "/out/a.png",
  url: "asset://a.png",
  width: 8,
  height: 8,
  size: 10,
  createdAt: 0,
  kind: "textToImage",
  params: null,
  expanded: null,
  recalled: null,
  source: "none",
  prompt: "a cat",
  negativePrompt: "",
  model: "",
  seed: 1,
  favorite: false,
};
const labels = (items: ReturnType<typeof imageMenuItems>) => items.map((i) => (i === "separator" ? "-" : i.label));

describe("imageMenuItems", () => {
  it("has no separators at the ends or next to each other", () => {
    const items = labels(imageMenuItems({ ...base, file: null, path: null }, { notify: () => undefined }));
    expect(items[0]).not.toBe("-");
    expect(items[items.length - 1]).not.toBe("-");
    expect(items.join(",")).not.toContain("-,-");
    expect(items).toContain("Save image as...");
  });

  it("has no View item and groups parameter, file, and delete actions with clean separators", () => {
    const items = labels(
      imageMenuItems(
        { ...base, hasParams: true, negativePrompt: "blurry" },
        {
          notify: () => undefined,
          onSendToTextToImage: () => undefined,
          onSendToImageToImage: () => undefined,
          onFavorite: () => undefined,
          onRename: () => undefined,
          onDelete: () => undefined,
        },
      ),
    );
    expect(items).not.toContain("View");
    expect(items).toEqual([
      "Send to Text to Image",
      "Send to Image to Image",
      "Copy positive prompt",
      "Copy negative prompt",
      "Copy seed",
      "-",
      "Save image as...",
      "Copy image",
      "Rename with the file name format",
      "Show in folder",
      "Add to favorites",
      "-",
      "Move to the recycle bin",
    ]);
  });

  it("acts on the selection for favorites, renaming and deleting", () => {
    const other = { ...base, id: "b.png", path: "b.png", favorite: true };
    const items = labels(
      imageMenuItems(
        { ...base, favorite: true },
        {
          notify: () => undefined,
          selection: [{ ...base, favorite: true }, other],
          onFavorite: () => undefined,
          onRename: () => undefined,
          onDelete: () => undefined,
        },
      ),
    );
    expect(items).toContain("Remove from favorites (2 images)");
    expect(items).toContain("Rename with the file name format (2 images)");
    expect(items).toContain("Move to the recycle bin (2 images)");
  });
});
