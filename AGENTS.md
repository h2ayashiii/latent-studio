# AGENTS.md

Guidance for AI coding agents working in this repository. Human-facing docs are in `README.md` and `docs/` (written in Japanese).

## Project

Latent Studio is a Windows desktop app for image generation, built with Tauri 2. It runs ComfyUI in WSL Containers (wslc), or connects to a ComfyUI the user started.

- Frontend: React 19 + TypeScript (strict), Vite. Lives in `src/`.
- Backend: Rust (edition 2021). Lives in `src-tauri/`.
- Target OS is Windows 11. Development and CI also run on Linux. wslc, the GPU and real generation can only be checked on a Windows machine.

## Commands

Run these from the repository root unless noted.

```bash
npm ci                    # install
npm run build             # type check (tsc) + Vite build; the Rust build embeds dist/
npm test                  # frontend unit tests (Vitest, src/**/__tests__)
npm run dev               # UI only, in a browser at http://localhost:1420
npm run tauri dev         # the desktop app
```

```bash
cd src-tauri
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

- Before you finish a change, run `npm run build`, `npm test`, clippy and `cargo test`. CI (`.github/workflows/ci.yml`) runs the same commands.
- CI runs when a pull request is opened, not on later pushes. After you push more commits to an open pull request, add the label `run-ci` to run it again (the run removes the label). main requires the commit status `ci` to pass on the pull request's latest commit.
- To build Rust on Linux, install the Tauri system libraries first: `libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`.
- Tests that need ComfyUI, wslc or Civitai are `#[ignore]`d in Rust and kept in `tests/` for TypeScript (`npm run test:integration`). Don't run them unless the user asks. See `docs/testing.md`.

## Layout

- `src/App.tsx`: app state (projects, generation, views).
- `src/components/`: UI panels and dialogs. Parts of the Images view are in `src/components/imageBrowser/`.
- `src/lib/comfy/`: ComfyUI client, WebSocket and workflow (graph) builder.
- `src/lib/gallery/`, `src/lib/prompt/`, `src/lib/models.ts`, `src/lib/backend.ts`: frontend logic per feature.
- `src/styles/`: CSS split by screen area. They are imported in order from `src/styles.css`, and the order matters.
- `src-tauri/src/lib.rs`: Tauri setup and the list of registered commands.
- `src-tauri/src/{backend,gallery,models}/`, `comfy.rs`, `output.rs`, `watch.rs`, `wildcards.rs`: backend modules.

For the full map, see `docs/development.md`. For runtime folders and how the app, wslc and ComfyUI relate, see `docs/architecture.md`.

## Conventions

- Code, comments, identifiers and commit messages are in English. Docs in `README.md`, `docs/` and `CHANGELOG.md` are in Japanese: keep them in Japanese.
- No formatter is configured (no Prettier, no `cargo fmt` in CI). Match the style of the surrounding code, and don't reformat files you aren't changing.
- Keep files focused. When a file grows large, split it by responsibility, as `src/lib/gallery/` does.
- Tauri commands:
  - Return `Result<T, String>`.
  - Run blocking file I/O in `tokio::task::spawn_blocking`.
  - Register each new command in `tauri::generate_handler!` in `src-tauri/src/lib.rs`.
- The frontend must still work in a plain browser. Guard Tauri-only calls with `isTauri()`.
- Tests must not touch real user folders, the real recycle bin or the network. Use temp dirs, and mark tests that need external services with `#[ignore]`.
- Don't bump versions in the repository. A release is `git tag vX.Y.Z && git push origin vX.Y.Z`: `build-windows.yml` writes the version from the tag (`scripts/set-version.mjs`), builds and creates the GitHub Release. Add user-visible changes to `CHANGELOG.md`. See "リリースの手順" in `docs/development.md`.

## Security and performance rules

- Keep the CSP in `src-tauri/tauri.conf.json`. If the UI needs a new source (for example, images from another host), add only that source to the matching directive. Never set the CSP to `null` or allow `unsafe-eval`.
- Keep capabilities minimal (`src-tauri/capabilities/default.json`).
- The ComfyUI relay (`comfy.rs`) only talks to loopback addresses.
- The Civitai API key is only sent to Civitai hosts.
- Start external processes with argument arrays, never through a shell.
- Validate paths that come from the frontend, and keep file access inside the output folder, the models folder or the app data folders.
- Deleting images moves them to the recycle bin.
- Avoid unbounded in-memory caches and work that repeats on every render. Galleries and model folders can hold thousands of files.

## Documentation

- When a user-visible feature changes, update `docs/features.md`, and `docs/architecture.md` if file locations change.
- Write a history entry in the same PR as any change to features, behavior, structure or security (not for typo or comment-only fixes).
  - Create `docs/history/NN-<topic>.md`, where `NN` is the highest existing number + 1.
  - List what was implemented, what was verified and what was not verified.
  - Add the file to the table in `docs/plan.md`.
- In your reports, say plainly what you could not verify (Windows, wslc, GPU, WebView2).

## Do not

- Copy code from Stability Matrix (AGPL-3.0). It may only serve as a reference for behavior. The project license is MIT with the Commons Clause (`LICENSE`).
- Commit `dist/`, `src-tauri/target/`, `src-tauri/gen/` or `src-tauri/wslcsdk/` (a downloaded DLL).
- Forget to run `node scripts/gen-third-party-notices.mjs` after changing dependencies. `THIRD-PARTY-NOTICES` ships with the app.
- Change `identifier` or `appDirectoriesOverride` in `tauri.conf.json`. This moves user data.
