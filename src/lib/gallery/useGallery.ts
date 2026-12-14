import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { GeneratedImage } from "../../types";
import type { ImageRef } from "../comfy/client";
import { itemFromFile, itemFromGenerated } from "./items";
import { DEFAULT_FOLDER_FORMAT, DEFAULT_NAME_FORMAT } from "./naming";
import type { GalleryFile, GalleryItem, GalleryList, GallerySettings, OutputInfo, StoreResult } from "./types";

export interface Gallery {
  available: boolean;
  dir: string | null;
  /** Folders below the output folder, `/` separated */
  folders: string[];
  items: GalleryItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Saves an image ComfyUI returned; returns null outside the desktop app */
  store: (ref: ImageRef, data: Uint8Array, name?: string, parameters?: string) => Promise<GalleryItem | null>;
  setFavorite: (items: GalleryItem[], favorite: boolean) => Promise<void>;
  /** Renames saved images; returns how many were renamed */
  rename: (renames: { item: GalleryItem; name: string }[]) => Promise<number>;
  settings: GallerySettings;
  saveSettings: (settings: GallerySettings) => Promise<void>;
  /** The output folder; null outside the desktop app */
  output: OutputInfo | null;
  /** Changes the output folder (null: the default) and reads the list again */
  setOutput: (path: string | null) => Promise<OutputInfo>;
  /** Images of this session that are not saved */
  addSession: (images: GeneratedImage[]) => void;
  remove: (items: GalleryItem[]) => Promise<number>;
  /** Moves saved images to a folder below the output folder ("": the output folder); returns how many moved */
  move: (items: GalleryItem[], folder: string) => Promise<number>;
  createFolder: (path: string) => Promise<string>;
  renameFolder: (path: string, name: string) => Promise<string>;
  deleteFolder: (path: string) => Promise<void>;
  openFolder: (path: string) => Promise<void>;
}

export function useGallery(): Gallery {
  const available = isTauri();
  const [dir, setDir] = useState<string | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  const [files, setFiles] = useState<GalleryItem[]>([]);
  const [session, setSession] = useState<GalleryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!available) return;
    setLoading(true);
    try {
      const list = await invoke<GalleryList>("gallery_list");
      setDir(list.dir);
      setFolders(list.folders ?? []);
      setFiles(list.images.map((f) => itemFromFile(f, list.dir)));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Files changed in the output folder (another program, a file manager): read the list again
  useEffect(() => {
    if (!available) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = listen("gallery-changed", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 500);
    });
    return () => {
      clearTimeout(timer);
      void stop.then((f) => f());
    };
  }, [available, refresh]);

  const [settings, setSettings] = useState<GallerySettings>({
    fileNameFormat: DEFAULT_NAME_FORMAT,
    folderFormat: DEFAULT_FOLDER_FORMAT,
  });
  useEffect(() => {
    if (available) {
      void invoke<GallerySettings>("gallery_settings")
        .then((s) => setSettings({ fileNameFormat: s.fileNameFormat, folderFormat: s.folderFormat || DEFAULT_FOLDER_FORMAT }))
        .catch(() => undefined);
    }
  }, [available]);
  const saveSettings = useCallback(
    async (next: GallerySettings) => {
      if (available) await invoke<void>("gallery_save_settings", { settings: next });
      setSettings(next);
    },
    [available],
  );

  const [output, setOutputInfo] = useState<OutputInfo | null>(null);
  useEffect(() => {
    if (available) void invoke<OutputInfo>("gallery_output").then(setOutputInfo).catch(() => undefined);
  }, [available]);
  const setOutput = useCallback(
    async (path: string | null) => {
      const info = await invoke<OutputInfo>("gallery_set_output", { path });
      setOutputInfo(info);
      await refresh();
      return info;
    },
    [refresh],
  );

  const store = useCallback(
    async (ref: ImageRef, data: Uint8Array, name?: string, parameters?: string) => {
      if (!available) return null;
      // The parameters text goes first in the body (it can be long); header values must be ASCII
      const text = parameters ? new TextEncoder().encode(parameters) : new Uint8Array();
      const body = new Uint8Array(text.length + data.length);
      body.set(text, 0);
      body.set(data, text.length);
      const result = await invoke<StoreResult>("gallery_store", body, {
        headers: {
          "x-subfolder": encodeURIComponent(ref.subfolder),
          "x-filename": encodeURIComponent(ref.filename),
          ...(name ? { "x-name": encodeURIComponent(name) } : {}),
          ...(text.length ? { "x-parameters-length": String(text.length) } : {}),
        },
      });
      const item = itemFromFile(result.image, dir);
      setFiles((list) => [item, ...list.filter((i) => i.id !== item.id)]);
      return item;
    },
    [available, dir],
  );

  const setFavorite = useCallback(async (list: GalleryItem[], favorite: boolean) => {
    const paths = new Set(list.flatMap((i) => (i.path ? [i.path] : [])));
    if (paths.size === 0) return;
    await invoke<void>("gallery_set_favorite", { paths: [...paths], favorite });
    setFiles((all) => all.map((i) => (i.path && paths.has(i.path) ? { ...i, favorite } : i)));
  }, []);

  const rename = useCallback(
    async (renames: { item: GalleryItem; name: string }[]) => {
      let count = 0;
      for (const { item, name } of renames) {
        if (!item.path) continue;
        const image = await invoke<GalleryFile>("gallery_rename", { path: item.path, name });
        const next = itemFromFile(image, dir);
        setFiles((all) => all.map((i) => (i.path === item.path ? next : i)));
        if (image.path !== item.path) count++;
      }
      return count;
    },
    [dir],
  );

  const addSession = useCallback((images: GeneratedImage[]) => {
    setSession((list) => [...images.map(itemFromGenerated).reverse(), ...list]);
  }, []);

  const remove = useCallback(
    async (items: GalleryItem[]) => {
      const ids = new Set(items.filter((i) => !i.path).map((i) => i.id));
      setSession((list) => list.filter((i) => !ids.has(i.id)));
      const paths = items.flatMap((i) => (i.path ? [i.path] : []));
      if (paths.length === 0) return ids.size;
      const removed = await invoke<string[]>("gallery_delete", { paths });
      const gone = new Set(removed);
      setFiles((list) => list.filter((i) => !i.path || !gone.has(i.path)));
      return ids.size + removed.length;
    },
    [],
  );

  const move = useCallback(
    async (list: GalleryItem[], folder: string) => {
      const target = folder.trim();
      const paths = list.flatMap((i) => {
        if (!i.path) return [];
        const at = i.path.lastIndexOf("/");
        const currentFolder = at < 0 ? "" : i.path.slice(0, at);
        return currentFolder === target ? [] : [i.path];
      });
      if (paths.length === 0) return 0;
      const moved = await invoke<GalleryFile[]>("gallery_move", { paths, folder: target });
      if (moved.length === paths.length) {
        const movedSet = new Set(paths);
        const replacements = moved.map((f) => itemFromFile(f, dir));
        const newIds = new Set(replacements.map((r) => r.id));
        setFiles((all) => [...replacements, ...all.filter((i) => (!i.path || !movedSet.has(i.path)) && !newIds.has(i.id))]);
      } else {
        await refresh();
      }
      return moved.length;
    },
    [dir, refresh],
  );

  const createFolder = useCallback(
    async (path: string) => {
      const created = await invoke<string>("gallery_create_folder", { path });
      // With its parent folders ("a/b" also makes "a"), as the next listing will have them
      const parts = created.split("/");
      const added = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
      setFolders((list) => [...new Set([...list, ...added])].sort());
      return created;
    },
    [],
  );

  const renameFolder = useCallback(
    async (path: string, name: string) => {
      const renamed = await invoke<string>("gallery_rename_folder", { path, name });
      if (renamed !== path) {
        const oldPrefix = `${path}/`;
        const newPrefix = `${renamed}/`;
        const rewrite = (p: string) => (p === path ? renamed : p.startsWith(oldPrefix) ? `${newPrefix}${p.slice(oldPrefix.length)}` : p);
        const sep = dir?.includes("\\") ? "\\" : "/";
        const base = dir?.replace(/[\\/]+$/, "") ?? null;
        setFolders((list) => [...new Set(list.map(rewrite))].sort());
        setFiles((all) =>
          all.map((i) => {
            if (!i.path || !i.path.startsWith(oldPrefix)) return i;
            const nextPath = `${newPrefix}${i.path.slice(oldPrefix.length)}`;
            const nextFile = base ? `${base}${sep}${nextPath.split("/").join(sep)}` : i.file;
            const nextUrl = nextFile && isTauri() ? convertFileSrc(nextFile) : i.url;
            return { ...i, id: nextPath, path: nextPath, file: nextFile, url: nextUrl };
          }),
        );
      }
      return renamed;
    },
    [dir],
  );

  const deleteFolder = useCallback(async (path: string) => {
    await invoke<void>("gallery_delete_folder", { path });
    const prefix = `${path}/`;
    setFolders((list) => list.filter((f) => f !== path && !f.startsWith(prefix)));
    setFiles((all) => all.filter((i) => !i.path || !i.path.startsWith(prefix)));
  }, []);

  const openFolder = useCallback(async (path: string) => {
    await invoke<void>("gallery_open_folder", { path });
  }, []);

  const items = useMemo(
    () => [...session, ...files].sort((a, b) => b.createdAt - a.createdAt),
    [session, files],
  );

  return {
    available,
    dir,
    folders,
    items,
    loading,
    error,
    refresh,
    store,
    setFavorite,
    rename,
    settings,
    saveSettings,
    output,
    setOutput,
    addSession,
    remove,
    move,
    createFolder,
    renameFolder,
    deleteFolder,
    openFolder,
  };
}
