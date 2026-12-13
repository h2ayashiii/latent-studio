#!/usr/bin/env node
// Write a version into the app before a CI build.
// build-windows.yml calls it with the release tag (v1.2.3), or with a
// development version (0.1.0-dev.5.g3df11f1) for other builds.
//
//   node scripts/set-version.mjs v1.2.3
//
// Files it changes:
//   - src-tauri/tauri.conf.json: the version the app shows and the installer uses
//   - src-tauri/Cargo.toml: the crate version (the exe's file information)
//   - src-tauri/Cargo.lock: the latent-studio entry (cargo --locked fails if it
//     differs from Cargo.toml)
//   - package.json

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const input = process.argv[2];
if (!input) {
  console.error("Usage: node scripts/set-version.mjs <v1.2.3 | 1.2.3>");
  process.exit(1);
}

// Tags start with v
const version = input.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Not a version: ${input} (expected v1.2.3)`);
  process.exit(1);
}

function read(relative) {
  return readFileSync(join(root, relative), "utf8");
}

/** Save the changed text. Nothing to do if the version is already the same. */
function save(relative, text, next) {
  if (next === text) {
    console.log(`${relative}: ${version} (unchanged)`);
    return;
  }
  writeFileSync(join(root, relative), next);
  console.log(`${relative}: ${version}`);
}

/** Replace the version that `pattern` matches in the whole file. */
function patch(relative, pattern) {
  const text = read(relative);
  if (!pattern.test(text)) throw new Error(`No version found in ${relative}`);
  save(relative, text, text.replace(pattern, `$1"${version}"`));
}

/** Only the version line in [package] of Cargo.toml, not the versions of dependencies. */
function patchCargoToml(relative) {
  const text = read(relative);
  const start = text.indexOf("[package]");
  if (start < 0) throw new Error(`No [package] in ${relative}`);
  const next = text.indexOf("\n[", start + 1);
  const end = next < 0 ? text.length : next;
  const pkg = text.slice(start, end);
  const pattern = /^(version\s*=\s*)"[^"]*"/m;
  if (!pattern.test(pkg)) throw new Error(`No version in [package] of ${relative}`);
  save(relative, text, text.slice(0, start) + pkg.replace(pattern, `$1"${version}"`) + text.slice(end));
}

// JSON: only the top-level "version" (two spaces of indent), keeping the rest as it is
patch("src-tauri/tauri.conf.json", /^( {2}"version"\s*:\s*)"[^"]*"/m);
patch("package.json", /^( {2}"version"\s*:\s*)"[^"]*"/m);
patchCargoToml("src-tauri/Cargo.toml");
// Cargo.lock: only the [[package]] entry named latent-studio
patch("src-tauri/Cargo.lock", /(\[\[package\]\]\r?\nname = "latent-studio"\r?\nversion = )"[^"]*"/);
