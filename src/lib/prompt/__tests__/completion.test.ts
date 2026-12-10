import { describe, expect, it } from "vitest";
import { getCompletions } from "../completion";

const sources = {
  loras: ["SDXL\\detail_tweaker.safetensors", "add_detail.safetensors", "style/neon.safetensors"],
  embeddings: ["EasyNegative", "neg/bad_hands"],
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

  it("suggests nothing elsewhere", () => {
    expect(getCompletions("a cat", 5, sources)).toBeNull();
    expect(getCompletions("<lora:x:1> ", 11, sources)).toBeNull();
  });
});
