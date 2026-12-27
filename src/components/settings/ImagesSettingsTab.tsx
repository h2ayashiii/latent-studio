import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { Backend, BackendInfo } from "../../lib/backend";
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

interface Props {
  gallery: Gallery;
  backend: Backend;
  onRestartBackend: () => Promise<void>;
  notify: (kind: "error" | "info", message: string) => void;
}

/** Output folder, file/folder naming format, and gallery cache settings */
export function ImagesSettingsTab({ gallery, backend, onRestartBackend, notify }: Props) {
  const output = gallery.output;
  const [outputBusy, setOutputBusy] = useState(false);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [mounted, setMounted] = useState<string | null>(null);

  const checkMounted = (path: string) =>
    invoke<BackendInfo>("backend_info")
      .then((info) => setMounted(info.mountedOutputDir && info.mountedOutputDir !== path ? info.mountedOutputDir : null))
      .catch(() => setMounted(null));

  useEffect(() => {
    if (output) void checkMounted(output.path);
  }, [output]);

  const changeOutput = async (path: string | null) => {
    setOutputBusy(true);
    try {
      const info = await gallery.setOutput(path);
      notify("info", `New images are saved to ${info.path}`);
      await checkMounted(info.path);
    } catch (e) {
      notify("error", String(e));
    } finally {
      setOutputBusy(false);
    }
  };

  const chooseOutput = async () => {
    setOutputBusy(true);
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
      setOutputBusy(false);
    }
  };

  const restart = async () => {
    setOutputBusy(true);
    try {
      await onRestartBackend();
      await backend.reload();
      if (output) await checkMounted(output.path);
    } catch (e) {
      notify("error", String(e));
    } finally {
      setOutputBusy(false);
    }
  };

  const clearCache = async () => {
    setCacheBusy(true);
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
      setCacheBusy(false);
    }
  };

  // File and folder name format
  const [format, setFormat] = useState(gallery.settings.fileNameFormat);
  const [folder, setFolder] = useState(gallery.settings.folderFormat);
  const input = useRef<HTMLInputElement>(null);
  const problem = checkNameFormat(format) ?? checkFolderFormat(folder);
  const nameChanged =
    format.trim() !== gallery.settings.fileNameFormat.trim() ||
    folder.trim() !== gallery.settings.folderFormat.trim();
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

  const saveNames = () =>
    void gallery
      .saveSettings({ fileNameFormat: format.trim(), folderFormat: folder.trim() })
      .then(() => notify("info", "Saved the file name format"))
      .catch((e) => notify("error", String(e)));

  return (
    <div className="settings-tab-body">
      {output && (
        <section className="settings-section">
          <div className="model-section-label">Output folder</div>
          <div className="name-format-row">
            <input className="text-input" value={output.path} readOnly title={output.path} />
            <button type="button" className="secondary-button" disabled={outputBusy} onClick={() => void chooseOutput()}>
              Change...
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={outputBusy || output.isDefault}
              onClick={() => void changeOutput(null)}
            >
              Default
            </button>
          </div>
          <div className="muted small">
            ComfyUI saves new images here, and the gallery lists this folder. Images already saved stay in the old
            folder: move them yourself if you want them listed. Default: {output.defaultPath}
          </div>
          {mounted && (
            <div className="name-hint small error-text">
              ComfyUI started by this app still saves to {mounted} until it restarts.{" "}
              <button type="button" className="link-button small" disabled={outputBusy} onClick={() => void restart()}>
                Restart ComfyUI
              </button>
            </div>
          )}
        </section>
      )}

      <section className="settings-section">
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
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !problem && nameChanged && saveNames()}
          />
          <span className="muted small">.png</span>
        </div>
        <div className={`name-hint small ${problem ? "error-text" : "muted"}`}>
          {problem ??
            `Example: ${example}.png (a number like -1 is added when the name is taken, e.g. images of one batch)`}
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
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !problem && nameChanged && saveNames()}
          />
        </div>
        <div className="muted small">
          Variables: {FOLDER_VARIABLES.map((v) => `{${v.name}}`).join(" ")}; separate folders with /, e.g. Output/
          {"{date}"} for a folder per day. Example: {formatFolder(folder, new Date())}/
        </div>
        <div className="muted small">
          The formats apply to new images. To rename saved images, select them and use Rename.
        </div>

        <div className="dialog-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={format === DEFAULT_NAME_FORMAT && folder === DEFAULT_FOLDER_FORMAT}
            onClick={() => {
              setFormat(DEFAULT_NAME_FORMAT);
              setFolder(DEFAULT_FOLDER_FORMAT);
            }}
          >
            Default
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="secondary-button"
            disabled={!nameChanged}
            onClick={() => {
              setFormat(gallery.settings.fileNameFormat);
              setFolder(gallery.settings.folderFormat);
            }}
          >
            Revert
          </button>
          <button type="button" className="primary-button" disabled={!!problem || !nameChanged} onClick={saveNames}>
            Save
          </button>
        </div>
      </section>

      {gallery.available && (
        <section className="settings-section">
          <div className="model-section-label">Cache</div>
          <div className="name-format-row">
            <button type="button" className="secondary-button" disabled={cacheBusy} onClick={() => void clearCache()}>
              {cacheBusy ? "Clearing..." : "Clear cache"}
            </button>
          </div>
          <div className="muted small">
            Removes the gallery index and cached thumbnails (including any older preview files). Favorites and settings
            are kept, and the cache is rebuilt as needed.
          </div>
        </section>
      )}
    </div>
  );
}
