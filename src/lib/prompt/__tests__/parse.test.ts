import { describe, expect, it } from "vitest";
import { embeddingExists, parsePrompt, resolveModelName } from "../parse";

describe("parsePrompt", () => {
  it("takes LoRA tags out of the text with their weights", () => {
    const parsed = parsePrompt("a cat, <lora:detail:0.8>, smile <lora:SDXL/style> <lora:mix:0.5:1.2>");
    expect(parsed.text).toBe("a cat, smile");
    expect(parsed.loras).toEqual([
      { name: "detail", modelStrength: 0.8, clipStrength: 0.8 },
      { name: "SDXL/style", modelStrength: 1, clipStrength: 1 },
      { name: "mix", modelStrength: 0.5, clipStrength: 1.2 },
    ]);
    expect(parsed.issues).toEqual([]);
  });

  it("drops comment lines and lines that held only tags", () => {
    const parsed = parsePrompt("# style notes\nmasterpiece\n<lora:a:1>\n// todo\nsunset, (sky:1.2)");
    expect(parsed.text).toBe("masterpiece\nsunset, (sky:1.2)");
    expect(parsed.loras.map((l) => l.name)).toEqual(["a"]);
  });

  it("keeps text without tags unchanged", () => {
    expect(parsePrompt("a  b ,c").text).toBe("a  b ,c");
  });

  it("reports malformed tags and repeated LoRAs", () => {
    const parsed = parsePrompt("<lora:> <lora:x:abc> <lora:y:1:1:1> <lora:z> <lora:Z:0.5>");
    expect(parsed.loras.map((l) => l.name)).toEqual(["z", "Z"]);
    expect(parsed.issues.map((i) => i.severity)).toEqual(["error", "error", "error", "warning"]);
  });

  it("turns <embedding:name> into ComfyUI's embedding syntax", () => {
    const parsed = parsePrompt("masterpiece,<embedding:easynegative>,smile, <embedding:neg/bad_hands:1.2>");
    expect(parsed.text).toBe("masterpiece, embedding:easynegative, smile, (embedding:neg/bad_hands:1.2)");
    expect(parsed.embeddings).toEqual(["easynegative", "neg/bad_hands"]);
    expect(parsed.issues).toEqual([]);
  });

  it("reports an embedding tag without a name or with a bad weight", () => {
    const parsed = parsePrompt("<embedding:> <embedding:x:abc>");
    expect(parsed.issues.map((i) => i.severity)).toEqual(["error", "error"]);
    expect(parsed.embeddings).toEqual([]);
  });

  it("finds embeddings and warns when ComfyUI would not see them", () => {
    const parsed = parsePrompt("embedding:easynegative, (embedding:bad_hands:1.2), worst,embedding:x");
    expect(parsed.embeddings).toEqual(["easynegative", "bad_hands", "x"]);
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.issues[0].message).toContain("embedding:x");
  });
});

describe("resolveModelName", () => {
  const files = ["SDXL/detail.safetensors", "SD15/detail.safetensors", "style_v2.safetensors", "SDXL\\Neon.safetensors"];

  it("matches exactly, without the extension, by folder and by unique file name", () => {
    expect(resolveModelName("style_v2.safetensors", files)).toEqual({ file: "style_v2.safetensors" });
    expect(resolveModelName("style_v2", files)).toEqual({ file: "style_v2.safetensors" });
    expect(resolveModelName("SDXL/detail", files)).toEqual({ file: "SDXL/detail.safetensors" });
    expect(resolveModelName("sdxl/neon", files)).toEqual({ file: "SDXL\\Neon.safetensors" });
    expect(resolveModelName("neon", files)).toEqual({ file: "SDXL\\Neon.safetensors" });
  });

  it("reports ambiguous and missing names", () => {
    expect(resolveModelName("detail", files)).toEqual({ error: expect.stringContaining("matches several files") });
    expect(resolveModelName("missing", files)).toEqual({ error: "LoRA not found: missing" });
  });
});

describe("embeddingExists", () => {
  it("compares without extension and folder", () => {
    expect(embeddingExists("easynegative", ["EasyNegative"])).toBe(true);
    expect(embeddingExists("neg/bad", ["neg/bad"])).toBe(true);
    expect(embeddingExists("other", ["EasyNegative"])).toBe(false);
  });
});
