import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { App } from "./App";
import "./styles.css";

// The desktop app has no browser menu (Back, Reload, Save image as...) on right click. Text fields and
// selected text keep it for cut, copy and paste; development builds keep it for the developer tools.
if (isTauri() && import.meta.env.PROD) {
  document.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement | null;
    const editable = target?.closest("input, textarea, [contenteditable='true']");
    const selected = (window.getSelection()?.toString() ?? "") !== "";
    if (!editable && !selected) e.preventDefault();
  });
  // Reloading the page would drop the open projects; printing prints the page
  document.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase();
    if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && (key === "r" || key === "p"))) e.preventDefault();
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
