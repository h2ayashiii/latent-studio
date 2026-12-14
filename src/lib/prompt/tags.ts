/**
 * Tag dictionary for the prompt's word suggestions. The backend reads the CSV files in
 * `Documents/LatentStudio/Tags` (columns tag,count,aliases) into one list sorted by count;
 * the search here is a scan that stops at the first hits, which is fast enough for a few
 * hundred thousand tags without building an index.
 */

import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

/** As the backend sends it */
export interface TagDictionaryData {
  tags: string[];
  counts: number[];
  /** [index into tags, alias] */
  aliases: [number, string][];
}

export interface TagMatch {
  /** With underscores, as in the dictionary */
  tag: string;
  count: number;
  /** The alias that matched, when the tag itself did not */
  alias?: string;
}

export const MIN_TAG_QUERY = 3;
export const MAX_TAG_MATCHES = 30;

/** "blue eyes" / "Blue_Eyes" / "hatsune miku \(vocaloid\)" → "blue_eyes" ... */
export function normalizeTagQuery(raw: string): string {
  return raw.replace(/\\([()])/g, "$1").trim().split(/\s+/).join("_").toLowerCase();
}

/** The text that goes into the prompt: spaces instead of underscores, parentheses escaped */
export function tagInsertText(tag: string): string {
  return tag.replace(/_/g, " ").replace(/([()])/g, "\\$1");
}

/** `startsWith`, or the start of a later word (`eyes` finds `blue_eyes`) */
const matches = (name: string, query: string, wordQuery: string) => name.startsWith(query) || name.includes(wordQuery);

/**
 * Best matches first: tags that start with the query, then tags with a word that does, then
 * aliases. Each group is in count order because the dictionary is.
 */
export function searchTags(data: TagDictionaryData, rawQuery: string, limit = MAX_TAG_MATCHES): TagMatch[] {
  const query = normalizeTagQuery(rawQuery);
  if (query.length < MIN_TAG_QUERY) return [];
  const wordQuery = `_${query}`;
  const { tags, counts, aliases } = data;
  const found: TagMatch[] = [];
  const seen = new Set<number>();

  for (let i = 0; i < tags.length && found.length < limit; i++) {
    if (tags[i].startsWith(query)) {
      found.push({ tag: tags[i], count: counts[i] });
      seen.add(i);
    }
  }
  for (let i = 0; i < tags.length && found.length < limit; i++) {
    if (!seen.has(i) && tags[i].includes(wordQuery)) {
      found.push({ tag: tags[i], count: counts[i] });
      seen.add(i);
    }
  }
  for (let i = 0; i < aliases.length && found.length < limit; i++) {
    const [index, alias] = aliases[i];
    if (!seen.has(index) && matches(alias, query, wordQuery)) {
      found.push({ tag: tags[index], count: counts[index], alias });
      seen.add(index);
    }
  }
  return found;
}

/** 1234 → "1.2k", 4800000 → "4.8M" */
export function formatCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return count > 0 ? String(count) : "";
}

// ---------- The loaded dictionary, shared by both prompt editors ----------

export interface TagStatus {
  data: TagDictionaryData | null;
  loading: boolean;
  /** For the menu: what was loaded and what was skipped */
  summary: string;
}

interface LoadResult extends TagDictionaryData {
  files: { name: string; tags: number }[];
  skipped: { name: string; reason: string }[];
}

let status: TagStatus = { data: null, loading: false, summary: "" };
let started = false;
const listeners = new Set<() => void>();

function publish(next: TagStatus) {
  status = next;
  listeners.forEach((l) => l());
}

function describe(result: LoadResult): string {
  const parts = [`Tags: ${result.tags.length.toLocaleString()} loaded`];
  if (result.files.length === 0 && result.skipped.length === 0) return "Tags: no CSV in the Tags folder";
  if (result.skipped.length > 0) {
    parts.push(`${result.skipped.length} file(s) skipped (${result.skipped.map((s) => s.name).join(", ")})`);
  }
  return parts.join(", ");
}

/** Reads the Tags folder. Does nothing outside the desktop app. */
export async function loadTags(): Promise<void> {
  if (!isTauri()) return;
  started = true;
  publish({ ...status, loading: true });
  try {
    const result = await invoke<LoadResult>("tags_load");
    publish({
      data: result.tags.length > 0 ? { tags: result.tags, counts: result.counts, aliases: result.aliases } : null,
      loading: false,
      summary: describe(result),
    });
  } catch (e) {
    publish({ data: null, loading: false, summary: `Tags: could not be loaded (${String(e)})` });
  }
}

/** Loads the dictionary the first time it is needed (the first focus of a prompt box) */
export function ensureTagsLoaded() {
  if (!started) void loadTags();
}

export function useTagStatus(): TagStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => status,
  );
}
