import { describe, expect, it } from "vitest";
import { formatCount, normalizeTagQuery, searchTags, tagInsertText, type TagDictionaryData } from "../tags";

// Sorted by count, as the backend sends it
const data: TagDictionaryData = {
  tags: ["1girl", "blue_eyes", "blue_sky", "hatsune_miku_(vocaloid)", "eyes_closed", "light_blue_eyes"],
  counts: [5000, 3000, 2000, 1500, 1000, 10],
  aliases: [
    [1, "aqua_eyes"],
    [3, "miku"],
  ],
};

describe("searchTags", () => {
  it("needs three letters", () => {
    expect(searchTags(data, "bl")).toEqual([]);
    expect(searchTags(data, "blu").length).toBeGreaterThan(0);
  });

  it("lists tags that start with the query first, then words inside tags, in count order", () => {
    expect(searchTags(data, "blue").map((m) => m.tag)).toEqual(["blue_eyes", "blue_sky", "light_blue_eyes"]);
    expect(searchTags(data, "eyes").map((m) => m.tag)).toEqual(["eyes_closed", "blue_eyes", "light_blue_eyes"]);
  });

  it("accepts spaces, capitals and escaped parentheses", () => {
    expect(searchTags(data, "Blue Eyes")[0].tag).toBe("blue_eyes");
    expect(searchTags(data, "hatsune miku \\(voc")[0].tag).toBe("hatsune_miku_(vocaloid)");
  });

  it("finds a tag by its alias, after the tags that match directly", () => {
    const found = searchTags(data, "aqua");
    expect(found).toEqual([{ tag: "blue_eyes", count: 3000, alias: "aqua_eyes" }]);
    expect(searchTags(data, "miku").map((m) => m.tag)).toEqual(["hatsune_miku_(vocaloid)"]);
  });

  it("does not repeat a tag and respects the limit", () => {
    expect(searchTags(data, "blue", 2)).toHaveLength(2);
    const dup = searchTags({ ...data, aliases: [[1, "blue_eyed"]] }, "blue_eye");
    expect(dup.filter((m) => m.tag === "blue_eyes")).toHaveLength(1);
  });
});

describe("tag text", () => {
  it("replaces underscores with spaces and escapes parentheses", () => {
    expect(tagInsertText("blue_eyes")).toBe("blue eyes");
    expect(tagInsertText("hatsune_miku_(vocaloid)")).toBe("hatsune miku \\(vocaloid\\)");
  });

  it("normalizes a query", () => {
    expect(normalizeTagQuery("  Blue   Eyes ")).toBe("blue_eyes");
  });

  it("shortens counts", () => {
    expect(formatCount(0)).toBe("");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1200)).toBe("1.2k");
    expect(formatCount(4800000)).toBe("4.8M");
    expect(formatCount(2000000)).toBe("2M");
  });
});
