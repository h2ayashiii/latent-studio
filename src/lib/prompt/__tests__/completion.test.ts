import { describe, expect, it } from "vitest";
import { getCompletions } from "../completion";

const sources = {
  loras: ["SDXL\\detail_tweaker.safetensors", "add_detail.safetensors", "style/neon.safetensors"],
  embeddings: ["EasyNegative", "neg/bad_hands"],
  wildcards: ["color", "people/hair"],
  tags: {
    tags: ["1girl", "blue_eyes", "hatsune_miku_(vocaloid)"],
    counts: [5000, 3000, 1500],
    aliases: [[2, "初音ミク"]] as [number, string][],
  },
};

describe("getCompletions", () => {
  it("suggests LoRAs inside a lora tag, best matches first", () => {
    const text = "a cat, <lora:det";
    const result = getCompletions(text, text.length, sources)!;
    expect(result.from).toBe(text.length - 3);
    expect(result.to).toBe(text.length);
    expect(result.items.map((i) => i.insert)).toEqual(["SDXL/detail_tweaker:1>", "add_detail:1>"]);
    expect(result.items[0]).toMatchObject({ label: "detail_tweaker", detail: "SDXL" });
  });

  it("replaces only the name when the tag is already closed", () => {
    const text = "<lora:ne:0.5>";
    const result = getCompletions(text, 8, sources)!;
    expect(result).toMatchObject({ from: 6, to: 8 });
    expect(result.items.map((i) => i.insert)).toEqual(["style/neon"]);
  });

  it("suggests embeddings after embedding:", () => {
    const text = "worst, embedding:ba";
    const result = getCompletions(text, text.length, sources)!;
    expect(result.items.map((i) => i.insert)).toEqual(["neg/bad_hands"]);
    expect(getCompletions("embedding:", 10, sources)!.items).toHaveLength(2);
  });

  it("suggests the kind of tag after < and the first letters", () => {
    const l = getCompletions("a, <l", 5, sources)!;
    expect(l).toMatchObject({ from: 3, to: 5 });
    expect(l.items.map((i) => i.insert)).toEqual(["<lora:"]);
    expect(getCompletions("<e", 2, sources)!.items.map((i) => i.insert)).toEqual(["<embedding:"]);
    expect(getCompletions("<w", 2, sources)!.items.map((i) => i.insert)).toEqual(["<wildcard:"]);
    expect(getCompletions("<", 1, sources)!.items).toHaveLength(3);
    expect(getCompletions("<x", 2, sources)).toBeNull();
  });

  it("does not repeat the colon when it is already there", () => {
    const text = "<lo:detail>";
    expect(getCompletions(text, 3, sources)!.items.map((i) => i.insert)).toEqual(["<lora"]);
  });

  it("suggests embeddings in an embedding tag and closes it", () => {
    const text = "<embedding:ba";
    const result = getCompletions(text, text.length, sources)!;
    expect(result.items.map((i) => i.insert)).toEqual(["neg/bad_hands>"]);
    const closed = "<embedding:ba>";
    expect(getCompletions(closed, 13, sources)!.items.map((i) => i.insert)).toEqual(["neg/bad_hands"]);
  });

  it("suggests wildcard names in a wildcard tag", () => {
    const text = "x, <wildcard:";
    const result = getCompletions(text, text.length, sources)!;
    expect(result.items.map((i) => i.insert)).toEqual(["color>", "people/hair>"]);
    expect(result.items[1]).toMatchObject({ label: "hair", detail: "people" });
    expect(getCompletions("<wildcard:ha", 12, sources)!.items.map((i) => i.insert)).toEqual(["people/hair>"]);
  });

  it("suggests words after three letters, with spaces instead of underscores", () => {
    expect(getCompletions("1girl, blu", 10, sources)).toMatchObject({ from: 7, to: 10 });
    expect(getCompletions("1girl, blu", 10, sources)!.items[0]).toMatchObject({ label: "blue eyes", insert: "blue eyes", detail: "3k" });
    expect(getCompletions("blue ey", 7, sources)!.items[0].insert).toBe("blue eyes");
    expect(getCompletions("bl", 2, sources)).toBeNull();
  });

  it("escapes parentheses and shows the alias that matched", () => {
    const item = getCompletions("a, 初音ミ", 7, sources)!.items[0];
    expect(item).toMatchObject({ label: "hatsune miku (vocaloid)", insert: "hatsune miku \\(vocaloid\\)", detail: "初音ミク · 1.5k" });
  });

  it("starts a word after a comma, a parenthesis, a colon, punctuation or a line break", () => {
    expect(getCompletions("(blu", 4, sources)!.from).toBe(1);
    expect(getCompletions("a\nblu", 5, sources)!.from).toBe(2);
    expect(getCompletions("a,blu", 5, sources)!.from).toBe(2);
    expect(getCompletions("a; blu", 6, sources)!.from).toBe(3);
    expect(getCompletions("a。blu", 5, sources)!.from).toBe(2);
    expect(getCompletions("a、blu", 5, sources)!.from).toBe(2);
    expect(getCompletions('"blu', 4, sources)!.from).toBe(1);
  });

  it("starts a word after any symbol followed by whitespace (such as a period and space)", () => {
    const afterPeriod = "a girl. blu";
    expect(getCompletions(afterPeriod, afterPeriod.length, sources)).toMatchObject({ from: 8, to: 11 });
    const multiWord = "a girl. blue ey";
    expect(getCompletions(multiWord, multiWord.length, sources)!.items[0].insert).toBe("blue eyes");
    expect(getCompletions("wow! blu", 8, sources)).toMatchObject({ from: 5, to: 8 });
    expect(getCompletions("what? blu", 9, sources)).toMatchObject({ from: 6, to: 9 });
    expect(getCompletions("red / blu", 9, sources)).toMatchObject({ from: 6, to: 9 });
    expect(getCompletions("a girl. ", 8, sources)).toBeNull();
  });

  it("does not suggest words in comments, wildcards, numbers, overly long text or when there is no dictionary", () => {
    expect(getCompletions("# blue", 6, sources)).toBeNull();
    expect(getCompletions("// blue", 7, sources)).toBeNull();
    expect(getCompletions("__blue", 6, sources)).toBeNull();
    expect(getCompletions("(a:1.25", 7, sources)).toBeNull();
    expect(getCompletions("a".repeat(101), 101, sources)).toBeNull();
    expect(getCompletions("blue", 4, { ...sources, tags: null })).toBeNull();
  });

  it("suggests nothing elsewhere", () => {
    expect(getCompletions("a cat", 5, sources)).toBeNull();
    expect(getCompletions("<lora:x:1> ", 11, sources)).toBeNull();
  });
});
