import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { BackendInfo } from "../../lib/backend";
import {
  checkFolderFormat,
  checkNameFormat,
  DEFAULT_FOLDER_FORMAT,
  DEFAULT_NAME_FORMAT,
  FOLDER_VARIABLES,
  formatFileName,
  formatFolder,
  NAME_VARIABLES,
  type Gallery,
} from "../../lib/gallery";
import type { ImageBrowserProps as Props } from "./types";

/** The output folder: change it, or go back to the default */
export function OutputSettings({
  gallery,
  notify,
  onRestartBackend,
}: {
  gallery: Gallery;
  notify: Props["notify"];
  onRestartBackend: Props["onRestartBackend"];
}) {
  const output = gallery.output;
  const [busy, setBusy] = useState(false);
  // The folder the app's running ComfyUI saves to, when that is not the output folder
  const [mounted, setMounted] = useState<string | null>(null);
  const checkMounted = (path: string) =>
    invoke<BackendInfo>("backend_info")
      .then((info) => setMounted(info.mountedOutputDir && info.mountedOutputDir !== path ? info.mountedOutputDir : null))
      .catch(() => setMounted(null));
  useEffect(() => {
    if (output) void checkMounted(output.path);
  }, [output]);

  const change = async (path: string | null) => {
    setBusy(true);
    try {
      const info = await gallery.setOutput(path);
      notify("info", `New images are saved to ${info.path}`);
      await checkMounted(info.path);
    } catch (e) {
      notify("error", String(e));
    } finally {
      setBusy(false);
    }
  };
  const choose = async () => {
    setBusy(true);
    try {
      const dir = await open({ directory: true, defaultPath: output?.path });
      if (typeof dir === "string") {
        const info = await gallery.setOutput(dir);
        notify("info", `New images are saved to ${info.path}`);
        await checkMounted(info.path);
      }
    } catch (e) {
      notify("error", String(e));
    } finally {
      setBusy(false);
    }
  };
  const restart = async () => {
    setBusy(true);
    try {
      await onRestartBackend();
      if (output) await checkMounted(output.path);
    } catch (e) {
      notify("error", String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!output) return null;
  return (
    <>
      <div className="model-section-label">Output folder</div>
      <div className="name-format-row">
        <input className="text-input" value={output.path} readOnly title={output.path} />
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void choose()}>
          Change...
        </button>
        <button type="button" className="secondary-button" disabled={busy || output.isDefault} onClick={() => void change(null)}>
          Default
        </button>
      </div>
      <div className="muted small">
        ComfyUI saves new images here, and the gallery lists this folder. Images already saved stay in the old folder:
        move them yourself if you want them listed. Default: {output.defaultPath}
      </div>
      {mounted && (
        <div className="name-hint small error-text">
          ComfyUI started by this app still saves to {mounted} until it restarts.{" "}
          <button type="button" className="link-button small" disabled={busy} onClick={() => void restart()}>
            Restart ComfyUI
          </button>
        </div>
      )}
    </>
  );
}

/** Clears the gallery cache (`index.json` and `thumbs/`); settings and favorites are kept */
export function CacheSettings({ gallery, notify }: { gallery: Gallery; notify: Props["notify"] }) {
  const [busy, setBusy] = useState(false);
  if (!gallery.available) return null;
  const clear = async () => {
    setBusy(true);
    try {
      const removed = await gallery.clearCache();
      notify(
        "info",
        removed > 0
          ? `Cleared gallery cache (${removed} thumbnail${removed === 1 ? "" : "s"} removed)`
          : "Cleared gallery cache",
      );
    } catch (e) {
      notify("error", String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="model-section-label">Cache</div>
      <div className="name-format-row">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void clear()}>
          {busy ? "Clearing..." : "Clear cache"}
        </button>
      </div>
      <div className="muted small">
        Removes the gallery index and cached thumbnails (including any older preview files). Favorites and settings are kept,
        and the cache is rebuilt as needed.
      </div>
    </>
  );
}

/** The file name format of saved images */
export function NameSettings({
  gallery,
  onClose,
  notify,
  onRestartBackend,
}: {
  gallery: Gallery;
  onClose: () => void;
  notify: Props["notify"];
  onRestartBackend: Props["onRestartBackend"];
}) {
  const [format, setFormat] = useState(gallery.settings.fileNameFormat);
  const [folder, setFolder] = useState(gallery.settings.folderFormat);
  const input = useRef<HTMLInputElement>(null);
  const problem = checkNameFormat(format) ?? checkFolderFormat(folder);
  const example = formatFileName(format, {
    seed: 124825529,
    modelHash: "b899d188a1",
    date: new Date(),
    prompt: "a cat in a garden, <lora:detail:0.5>",
    model: "SDXL/juggernautXL_v9.safetensors",
    width: 832,
    height: 1216,
  });

  // Where a clicked variable goes: the caret, remembered while the input is not focused
  const caret = useRef<number | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const remember = () => (caret.current = input.current?.selectionStart ?? null);
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    const at = pendingCaret.current;
    pendingCaret.current = null;
    input.current?.focus();
    input.current?.setSelectionRange(at, at);
    caret.current = at;
  }, [format]);

  const insert = (name: string) => {
    const at = Math.min(caret.current ?? format.length, format.length);
    setFormat(`${format.slice(0, at)}{${name}}${format.slice(at)}`);
    pendingCaret.current = at + name.length + 2;
  };

  const save = () =>
    void gallery
      .saveSettings({ fileNameFormat: format.trim(), folderFormat: folder.trim() })
      .then(() => {
        notify("info", "Saved the file name format");
        onClose();
      })
      .catch((e) => notify("error", String(e)));

  return (
    <div className="name-settings">
      <OutputSettings gallery={gallery} notify={notify} onRestartBackend={onRestartBackend} />
      <CacheSettings gallery={gallery} notify={notify} />
      <div className="model-section-label">File name of saved images</div>
      <div className="name-format-row">
        <input
          ref={input}
          className="text-input"
          value={format}
          spellCheck={false}
          onChange={(e) => {
            setFormat(e.target.value);
            caret.current = e.target.selectionStart;
          }}
          onSelect={remember}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !problem && save()}
        />
        <span className="muted small">.png</span>
      </div>
      <div className={`name-hint small ${problem ? "error-text" : "muted"}`}>
        {problem ?? `Example: ${example}.png (a number like -1 is added when the name is taken, e.g. images of one batch)`}
      </div>
      <table className="name-variables">
        <thead>
          <tr>
            <th>Variable</th>
            <th>Example</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {NAME_VARIABLES.map((v) => (
            <tr key={v.name} onClick={() => insert(v.name)} title="Click to insert">
              <td>
                <code>{`{${v.name}}`}</code>
              </td>
              <td>{v.example}</td>
              <td className="muted">{v.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="model-section-label">Folder for new images (in the output folder)</div>
      <div className="name-format-row">
        <input
          className="text-input"
          value={folder}
          spellCheck={false}
          onChange={(e) => setFolder(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !problem && save()}
        />
      </div>
      <div className="muted small">
        Variables: {FOLDER_VARIABLES.map((v) => `{${v.name}}`).join(" ")}; separate folders with /, e.g. Output/{"{date}"} for a folder per day. Example:{" "}
        {formatFolder(folder, new Date())}/
      </div>
      <div className="muted small">
        The formats apply to new images. To rename saved images, select them and use Rename.
      </div>
      <div className="model-actions">
        <button type="button" className="primary-button" disabled={!!problem} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            setFormat(DEFAULT_NAME_FORMAT);
            setFolder(DEFAULT_FOLDER_FORMAT);
          }}
        >
          Default
        </button>
        <button type="button" className="secondary-button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
