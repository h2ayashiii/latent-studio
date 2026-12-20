/**
 * Random parts of a prompt, chosen from the seed so a seed gives the same text again:
 *
 * - `<wildcard:name>` (or `__name__`) is a random line of `Documents/LatentStudio/Wildcards/name.txt`
 *   (`<wildcard:folder/name>` for subfolders).
 * - `{a|b|c}` is one of the choices. `{prompt}` (no `|`) is left alone: Styles use it.
 *
 * Wildcard lines may hold choices and other wildcards; they are expanded too, up to a depth limit.
 */

export type WildcardFiles = Record<string, string[]>;

const WILDCARD = /__([\w\-./ ]+?)__|<wildcard:([^<>\n]+)>/gi;
const CHOICES = /\{([^{}]*\|[^{}]*)\}/g;
const MAX_ROUNDS = 20;

export class WildcardError extends Error {}

/** Deterministic random numbers in [0, 1) from a seed */
export function seededRandom(seed: number) {
  let a = (Math.floor(seed) ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hasRandomParts(text: string): boolean {
  WILDCARD.lastIndex = 0;
  CHOICES.lastIndex = 0;
  const found = WILDCARD.test(text) || CHOICES.test(text);
  WILDCARD.lastIndex = 0;
  CHOICES.lastIndex = 0;
  return found;
}

function findFile(files: WildcardFiles, name: string): string[] | undefined {
  const wanted = name.trim().replace(/\\/g, "/").replace(/\.txt$/i, "").toLowerCase();
  const key = Object.keys(files).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? undefined : files[key];
}

/**
 * Expands the random parts. `files` is null where wildcard files cannot be read (the browser);
 * choices still work there.
 */
export function expandRandom(text: string, random: () => number, files: WildcardFiles | null): string {
  const pick = <T,>(list: T[]) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  let current = text;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (!hasRandomParts(current)) return current;
    current = current
      .replace(CHOICES, (_, body: string) => pick(body.split("|")).trim())
      .replace(WILDCARD, (_, underscored: string | undefined, tagged: string | undefined) => {
        const name = underscored ?? tagged ?? "";
        if (!files) throw new WildcardError(`Wildcard __${name}__: wildcard files can only be used in the desktop app`);
        const lines = findFile(files, name);
        if (!lines) throw new WildcardError(`Wildcard file not found: ${name}.txt (in the wildcards folder)`);
        if (lines.length === 0) throw new WildcardError(`Wildcard file is empty: ${name}.txt`);
        return pick(lines);
      });
  }
  throw new WildcardError("Wildcards nest too deeply (a wildcard may refer to itself)");
}
