import { describe, expect, it } from "vitest";
import { adjustEmphasisWeight } from "../weight";

describe("adjustEmphasisWeight", () => {
  it("steps between 0.9, bare parentheses, and 1.1", () => {
    // (word:0.9) -> (word)
    const upFrom09 = adjustEmphasisWeight("(word:0.9)", 3, 1);
    expect(upFrom09).toEqual({ text: "(word)", cursor: 3 });

    // (word) -> (word:1.1)
    const upFrom1 = adjustEmphasisWeight("(word)", 3, 1);
    expect(upFrom1).toEqual({ text: "(word:1.1)", cursor: 3 });

    // (word:1.1) -> (word)
    const downFrom11 = adjustEmphasisWeight("(word:1.1)", 3, -1);
    expect(downFrom11).toEqual({ text: "(word)", cursor: 3 });

    // (word) -> (word:0.9)
    const downFrom1 = adjustEmphasisWeight("(word)", 3, -1);
    expect(downFrom1).toEqual({ text: "(word:0.9)", cursor: 3 });
  });

  it("increments and decrements decimal weights cleanly without float drift", () => {
    expect(adjustEmphasisWeight("(cat:1.2)", 2, 1)).toEqual({ text: "(cat:1.3)", cursor: 2 });
    expect(adjustEmphasisWeight("(cat:1.3)", 2, -1)).toEqual({ text: "(cat:1.2)", cursor: 2 });
    expect(adjustEmphasisWeight("(cat:1.9)", 2, 1)).toEqual({ text: "(cat:2.0)", cursor: 2 });
    expect(adjustEmphasisWeight("(cat:2.0)", 2, -1)).toEqual({ text: "(cat:1.9)", cursor: 2 });
  });

  it("clamps weight at 0.0 when decrementing", () => {
    expect(adjustEmphasisWeight("(cat:0.1)", 2, -1)).toEqual({ text: "(cat:0.0)", cursor: 2 });
    expect(adjustEmphasisWeight("(cat:0.0)", 2, -1)).toEqual({ text: "(cat:0.0)", cursor: 2 });
  });

  it("targets the innermost enclosing parentheses", () => {
    const text = "masterpiece, ((red eyes:1.2), smiling)";
    const cursor = text.indexOf("red") + 1;
    expect(adjustEmphasisWeight(text, cursor, 1)).toEqual({
      text: "masterpiece, ((red eyes:1.3), smiling)",
      cursor,
    });
  });

  it("handles embeddings with and without weights", () => {
    expect(adjustEmphasisWeight("(embedding:bad:1.2)", 5, 1)).toEqual({
      text: "(embedding:bad:1.3)",
      cursor: 5,
    });
    expect(adjustEmphasisWeight("(embedding:bad)", 5, 1)).toEqual({
      text: "(embedding:bad:1.1)",
      cursor: 5,
    });
    expect(adjustEmphasisWeight("(embedding:bad:1.1)", 5, -1)).toEqual({
      text: "(embedding:bad)",
      cursor: 5,
    });
  });

  it("ignores escaped parentheses and returns null outside parentheses", () => {
    expect(adjustEmphasisWeight("cat, dog", 2, 1)).toBeNull();
    expect(adjustEmphasisWeight("cat \\(dog\\)", 8, 1)).toBeNull();
    expect(adjustEmphasisWeight("()", 1, 1)).toBeNull();
  });

  it("clamps the cursor when removing the weight suffix shortens the group", () => {
    const text = "(word:1.1)";
    // cursor right before ')'
    expect(adjustEmphasisWeight(text, text.length - 1, -1)).toEqual({
      text: "(word)",
      cursor: "(word)".length - 1,
    });
  });
});
