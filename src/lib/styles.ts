import { useCallback, useState } from "react";
import type { PromptStyle } from "../types";

/** The user's saved styles. No styles come with the app. */
const STORAGE_KEY = "latent-studio.styles";

function load(): PromptStyle[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter(
          (s): s is PromptStyle =>
            typeof s?.name === "string" && typeof s?.prompt === "string" && typeof s?.negativePrompt === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export function useStyleLibrary() {
  const [styles, setStyles] = useState<PromptStyle[]>(load);
  const save = useCallback((next: PromptStyle[]) => {
    setStyles(next);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }, []);
  return { styles, save };
}
