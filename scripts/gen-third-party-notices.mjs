#!/usr/bin/env node
// Writes THIRD-PARTY-NOTICES: the third-party software in the Windows build of the app.
// Run it again after adding or removing dependencies:
//
//   node scripts/gen-third-party-notices.mjs
//
// - Rust crates: the normal dependencies reachable from the app in `cargo metadata` for the Windows
//   target (build and dev dependencies are left out).
// - npm packages: the packages in package-lock.json that are not dev dependencies. Vite bundles them
//   into the frontend.
// - wslcsdk.dll: embedded in the app (see scripts/fetch-wslcsdk.mjs).
//
// Needs the network the first time, for crates that only the Windows target uses.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outPath = join(root, "THIRD-PARTY-NOTICES");
const TARGET = "x86_64-pc-windows-msvc";

// Where the full texts are. Add an entry when a new identifier appears.
const LICENSE_URLS = [
  ["MIT", "https://opensource.org/license/mit"],
  ["Apache-2.0", "https://www.apache.org/licenses/LICENSE-2.0"],
  ["BSD-2-Clause", "https://opensource.org/license/bsd-2-clause"],
  ["BSD-3-Clause", "https://opensource.org/license/bsd-3-clause"],
  ["ISC", "https://opensource.org/license/isc-license-txt"],
  ["MPL-2.0", "https://www.mozilla.org/MPL/2.0/"],
  ["Zlib", "https://opensource.org/license/zlib"],
  ["Unicode-3.0", "https://www.unicode.org/license.txt"],
  ["Unlicense", "https://unlicense.org/"],
  ["0BSD", "https://opensource.org/license/0bsd"],
  ["CC0-1.0", "https://creativecommons.org/publicdomain/zero/1.0/legalcode"],
  ["MIT-0", "https://opensource.org/license/mit-0"],
  ["BSL-1.0", "https://www.boost.org/LICENSE_1_0.txt"],
];

// Rust crates
const metadata = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--manifest-path",
      join(root, "src-tauri/Cargo.toml"),
      "--format-version",
      "1",
      "--filter-platform",
      TARGET,
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  ),
);
const packages = new Map(metadata.packages.map((p) => [p.id, p]));
const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));
const rootId = metadata.resolve.root ?? metadata.workspace_members[0];
const reachable = new Set();
const queue = [rootId];
while (queue.length > 0) {
  const node = nodes.get(queue.shift());
  if (!node) continue;
  for (const dep of node.deps) {
    const normal = dep.dep_kinds.some((k) => !k.kind);
    if (!normal || reachable.has(dep.pkg)) continue;
    reachable.add(dep.pkg);
    queue.push(dep.pkg);
  }
}
const crates = [...reachable].map((id) => packages.get(id)).filter(Boolean);

// npm packages
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const npm = [];
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path || entry.dev) continue;
  const name = path.replace(/^.*node_modules\//, "");
  let repository = null;
  try {
    const manifest = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
    const repo = manifest.repository;
    repository = typeof repo === "string" ? repo : (repo?.url ?? null);
  } catch {
    // node_modules is not installed: list the package without its repository
  }
  npm.push({ name, version: entry.version, license: entry.license, repository });
}

function grouped(items) {
  const groups = new Map();
  for (const item of items) {
    const license = item.license ?? "(no license stated)";
    if (!groups.has(license)) groups.set(license, []);
    groups.get(license).push(item);
  }
  const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
  // Most used first; the same order on every run
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([license, list]) => [license, list.sort(byName)]);
}

function listing(lines, items) {
  for (const [license, list] of grouped(items)) {
    lines.push("", `--- ${license}  (${list.length}) ---`, "");
    for (const item of list) {
      lines.push(`  ${item.name} ${item.version}`);
      if (item.repository) lines.push(`      ${item.repository.replace(/^git\+/, "")}`);
    }
  }
}

const lines = [
  "Latent Studio 第三者ソフトウェアのライセンス表示",
  "================================================",
  "",
  "Latent Studio の配布物（インストーラーとポータブル版）には、以下のソフトウェアが",
  "含まれています。それぞれの著作権は各プロジェクトの権利者に帰属し、下記のライセンスの",
  "もとで利用しています。Latent Studio 本体のライセンス（Commons Clause + MIT）は",
  "同梱の LICENSE を参照してください。",
  "",
  "この一覧は scripts/gen-third-party-notices.mjs で生成しています。対象は Windows 向けの",
  "ビルドに入る Rust の通常依存（build-dependencies と dev-dependencies は除く）、画面に",
  "同梱する npm のパッケージ（devDependencies は除く）、アプリに埋め込む wslcsdk.dll です。",
  "",
  "次のものは配布物に含みません：ComfyUI と、セットアップ時に GitHub から取得する",
  "カスタムノード（それぞれのライセンスは各リポジトリを参照）、コンテナのイメージに",
  "入れるソフトウェア、画面の描画に使う WebView2（OS のコンポーネント）。",
  "",
  "ライセンス全文は、各ライセンスの正式なテキストを参照してください。",
];
const width = Math.max(...LICENSE_URLS.map(([id]) => id.length));
for (const [id, url] of LICENSE_URLS) lines.push(`  ${id.padEnd(width)}  ${url}`);
lines.push(
  "",
  "「A OR B」と記載されているものは、利用者がいずれかを選択できることを示します。",
  "",
  "MPL-2.0 について",
  "----------------",
  "下記のうち MPL-2.0 のものは、そのファイルを改変した場合に改変部分のソース公開を",
  "求めるライセンスです。Latent Studio はこれらを改変せずに利用しているため追加の義務は",
  "生じませんが、ソースは各プロジェクトのリポジトリで入手できます。",
  "",
  "",
  "WSL Containers SDK（wslcsdk.dll）",
  "================================",
  "",
  "  Microsoft.WSL.Containers (NuGet)  MIT",
  "      https://www.nuget.org/packages/Microsoft.WSL.Containers",
  "  アプリに埋め込み、wslc のセッションを作るときに %LOCALAPPDATA%\\LatentStudio\\wslc\\sdk\\",
  "  に書き出します。パッケージの NOTICE.txt も同じ場所に書き出します。",
  "",
  "",
  `npm のパッケージ（${npm.length} 件）`,
  "========================================",
);
listing(lines, npm);
lines.push("", "", `Rust のクレート（${crates.length} 件）`, "========================================");
listing(lines, crates);

const unknown = new Set(
  [...crates, ...npm]
    .flatMap((p) => (p.license ?? "").split(/\s+(?:OR|AND|WITH)\s+|[()/]/))
    .map((id) => id.trim())
    .filter((id) => id && !LICENSE_URLS.some(([known]) => known === id)),
);
if (unknown.size > 0) console.warn(`License identifiers without a URL: ${[...unknown].join(", ")}`);

writeFileSync(outPath, `${lines.join("\n")}\n`);
console.log(`THIRD-PARTY-NOTICES: ${npm.length} npm packages, ${crates.length} crates`);
