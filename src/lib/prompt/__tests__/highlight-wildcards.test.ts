import { describe, expect, it } from "vitest";
import { highlightPrompt } from "../highlight";
import { expandRandom, hasRandomParts, seededRandom } from "../wildcards";

describe("highlightPrompt", () => {
  it("keeps the text and marks the syntax", () => {
    const text = "# note\na (cat:1.2), <lora:detail:0.8> embedding:bad __color__ {x|y}\n// end";
    const tokens = highlightPrompt(text);
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    const kinds = Object.fromEntries(tokens.filter((t) => t.kind !== "text").map((t) => [t.text.trim(), t.kind]));
    expect(kinds).toMatchObject({
      "# note": "comment",
      "<lora:detail:0.8>": "lora",
      "embedding:bad": "embedding",
      __color__: "wildcard",
      "{x|y}": "choice",
      ":1.2": "weight",
      "// end": "comment",
    });
    expect(tokens.some((t) => t.kind === "paren" && t.text === "(")).toBe(true);
  });

  it("marks <embedding:...> and <wildcard:...> tags", () => {
    const text = "a <embedding:bad:1.2> <wildcard:people/hair>";
    const tokens = highlightPrompt(text);
    expect(tokens.map((t) => t.text).join("")).toBe(text);
    const kinds = Object.fromEntries(tokens.filter((t) => t.kind !== "text").map((t) => [t.text, t.kind]));
    expect(kinds).toEqual({ "<embedding:bad:1.2>": "embedding", "<wildcard:people/hair>": "wildcard" });
  });

  it("does not mark a word that only contains embedding:", () => {
    expect(highlightPrompt("myembedding:x").every((t) => t.kind === "text")).toBe(true);
  });
});

describe("wildcards", () => {
  const files = { color: ["red", "blue", "green"], "people/hair": ["{long|short} hair"], loop: ["__loop__"] };

  it("expands the same way for the same seed", () => {
    const text = "a __color__ cat, __People/Hair__, {big|small}";
    const a = expandRandom(text, seededRandom(42), files);
    expect(a).toBe(expandRandom(text, seededRandom(42), files));
    expect(a).toMatch(/^a (red|blue|green) cat, (long|short) hair, (big|small)$/);
    const seen = new Set(Array.from({ length: 30 }, (_, i) => expandRandom("__color__", seededRandom(i), files)));
    expect(seen.size).toBe(3);
  });

  it("expands <wildcard:name> like __name__", () => {
    const text = "<wildcard:color>, <Wildcard:people/hair>";
    expect(hasRandomParts(text)).toBe(true);
    expect(expandRandom(text, seededRandom(7), files)).toMatch(/^(red|blue|green), (long|short) hair$/);
    expect(expandRandom("<wildcard:color>", seededRandom(3), files)).toBe(expandRandom("__color__", seededRandom(3), files));
    expect(() => expandRandom("<wildcard:nope>", seededRandom(1), files)).toThrow(/not found: nope.txt/);
  });

  it("leaves {prompt} and plain text alone", () => {
    expect(hasRandomParts("{prompt}, best quality")).toBe(false);
    expect(expandRandom("{prompt}", seededRandom(1), files)).toBe("{prompt}");
  });

  it("reports missing, empty, unavailable and endless wildcards", () => {
    expect(() => expandRandom("__nope__", seededRandom(1), files)).toThrow(/not found: nope.txt/);
    expect(() => expandRandom("__e__", seededRandom(1), { e: [] })).toThrow(/empty/);
    expect(() => expandRandom("__color__", seededRandom(1), null)).toThrow(/desktop app/);
    expect(expandRandom("{a|b}", seededRandom(1), null)).toMatch(/^[ab]$/);
    expect(() => expandRandom("__loop__", seededRandom(1), files)).toThrow(/too deeply/);
  });
});
