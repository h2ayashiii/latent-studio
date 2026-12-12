// Downloads the WSL Containers SDK (wslcsdk.dll, MIT) from nuget.org for the Windows build.
// The app embeds the DLL and uses it only to create its own wslc session ("latent-studio").
//
// Writes src-tauri/wslcsdk/<arch>/wslcsdk.dll and src-tauri/wslcsdk/NOTICE.txt (not in git).
// Runs from Tauri's beforeBuildCommand / beforeDevCommand; does nothing unless the target is Windows
// (TAURI_ENV_PLATFORM), or when run with --force. The package and the DLL are checked against SHA-256.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const VERSION = "3.1.0";
const PACKAGE_URL = `https://api.nuget.org/v3-flatcontainer/microsoft.wsl.containers/${VERSION}/microsoft.wsl.containers.${VERSION}.nupkg`;
const PACKAGE_SHA256 = "ae033a824fbabc0e21c0cf2575bb536042f0f384b8dcf36ac38f5f00c5ee3c40";
const DLLS = {
  x64: { entry: "runtimes/win-x64/native/wslcsdk.dll", sha256: "7bf30277c11b04f7bdfd181d25fd3337581ae83540c7552164b1ee32c93cce4a" },
  arm64: { entry: "runtimes/win-arm64/native/wslcsdk.dll", sha256: "76d806ca32d3d354575353bf60a3df7aecd99086bbe61d83b772dbc5b8aee412" },
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "wslcsdk");
const force = process.argv.includes("--force");
const platform = process.env.TAURI_ENV_PLATFORM ?? (process.platform === "win32" ? "windows" : process.platform);
if (platform !== "windows" && !force) process.exit(0);
const targetArch = process.env.TAURI_ENV_ARCH ?? process.arch;
const arch = targetArch === "aarch64" || targetArch === "arm64" ? "arm64" : "x64";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const dllPath = join(root, arch, "wslcsdk.dll");
const noticePath = join(root, "NOTICE.txt");
const expected = DLLS[arch];

if (existsSync(dllPath) && existsSync(noticePath) && sha256(readFileSync(dllPath)) === expected.sha256) {
  process.exit(0);
}

console.log(`Downloading the WSL Containers SDK ${VERSION} from nuget.org`);
const response = await fetch(PACKAGE_URL);
if (!response.ok) throw new Error(`${PACKAGE_URL}: HTTP ${response.status}`);
const nupkg = Buffer.from(await response.arrayBuffer());
if (sha256(nupkg) !== PACKAGE_SHA256) throw new Error("The SDK package does not match its SHA-256");

/** One file of a zip archive (a .nupkg is a zip), by name */
function unzip(zip, name) {
  // End of central directory: the last "PK\5\6"
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Not a zip archive");
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("Broken zip directory");
    const method = zip.readUInt16LE(offset + 10);
    const compressed = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const local = zip.readUInt32LE(offset + 42);
    const entry = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (entry === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + compressed);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error(`Unsupported compression in ${name}`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`${name} is not in the package`);
}

const dll = unzip(nupkg, expected.entry);
if (sha256(dll) !== expected.sha256) throw new Error("wslcsdk.dll does not match its SHA-256");
mkdirSync(dirname(dllPath), { recursive: true });
writeFileSync(dllPath, dll);
writeFileSync(noticePath, unzip(nupkg, "NOTICE.txt"));
console.log(`Wrote ${dllPath}`);
