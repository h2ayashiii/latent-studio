import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackendDialog } from "./components/BackendDialog";
import { ConfigPanel } from "./components/ConfigPanel";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { Panel } from "./components/Controls";
import { Gallery } from "./components/Gallery";
import { GenerateBar } from "./components/GenerateBar";
import { ModelBrowser, type ModelUse } from "./components/ModelBrowser";
import { ImageOutput } from "./components/ImageOutput";
import { PromptPanel } from "./components/PromptPanel";
import { ImageBrowser } from "./components/ImageBrowser";
import { TitleBar, type View } from "./components/TitleBar";
import { Toasts, type Toast } from "./components/Toasts";
import { createProject, newId, randomSeed } from "./defaults";
import { GenerationCancelledError } from "./lib/comfy/connection";
import { generateSimulated, generateWithComfy } from "./lib/generation";
import { useBackend } from "./lib/backend";
import { formatFileName, generatedFromItem, inputImageFromItem, useGallery, type GalleryItem } from "./lib/gallery";
import { useModels, type ModelEntry, type ModelList } from "./lib/models";
import { invoke } from "@tauri-apps/api/core";
import { loraTagName } from "./lib/prompt/completion";
import { getOptionLists } from "./lib/optionLists";
import { useComfy } from "./lib/useComfy";
import type { GenerationParams, GenerationProgress, Project, ProjectKind } from "./types";
import type { ImageRef } from "./lib/comfy/client";

const TOAST_DURATION_MS = 8000;

export function App() {
  const [projects, setProjects] = useState<Project[]>(() => [createProject("textToImage", 1)]);
  const [activeId, setActiveId] = useState(() => projects[0].id);
  const [progress, setProgress] = useState<GenerationProgress | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fitToView, setFitToView] = useState(true);
  const [repeat, setRepeat] = useState(false);
  const [gridView, setGridView] = useState(false);
  const [showConnection, setShowConnection] = useState(false);
  const [showBackend, setShowBackend] = useState(false);
  const [view, setView] = useState<View>("generate");
  const [kindRequest, setKindRequest] = useState<{ kind: string | null; at: number }>({ kind: null, at: 0 });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;
  const projectCounter = useRef(1);

  const comfy = useComfy();
  const lists = useMemo(() => getOptionLists(comfy.state.options), [comfy.state.options]);
  const active = projects.find((p) => p.id === activeId) ?? projects[0];

  const notify = useCallback((kind: Toast["kind"], message: string) => {
    const id = newId("toast");
    setToasts((t) => [...t, { id, kind, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), TOAST_DURATION_MS);
  }, []);

  const backend = useBackend();
  const gallery = useGallery();
  const { connect: connectComfy, disconnect: disconnectComfy } = comfy;
  const startBackend = useCallback(() => {
    backend
      .start()
      .then((url) => connectComfy(url))
      .catch((e) => notify("error", String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend.start, connectComfy, notify]);
  const stopBackend = useCallback(() => {
    disconnectComfy();
    backend.stop().catch((e) => notify("error", String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend.stop, disconnectComfy, notify]);

  // On launch: open setup the first time, otherwise start ComfyUI if the settings say so
  const launched = useRef(false);
  useEffect(() => {
    const info = backend.info;
    if (!info || launched.current) return;
    launched.current = true;
    if (info.status.phase === "needsSetup") setShowBackend(true);
    else if (info.status.phase === "stopped" && info.settings.autoStart) startBackend();
    else if (info.status.phase === "running" && info.status.url) void connectComfy(info.status.url);
  }, [backend.info, startBackend, connectComfy]);

  const updateProject = useCallback((id: string, update: (p: Project) => Project) => {
    setProjects((list) => list.map((p) => (p.id === id ? update(p) : p)));
  }, []);

  // Pick the first checkpoint for projects without a model once ComfyUI lists them
  useEffect(() => {
    const first = comfy.state.options?.checkpoints[0];
    if (!first) return;
    setProjects((list) =>
      list.map((p) => (p.params.model ? p : { ...p, params: { ...p.params, model: first } })),
    );
  }, [comfy.state.options]);

  const updateParams = (patch: Partial<GenerationParams>) =>
    updateProject(active.id, (p) => ({ ...p, params: { ...p.params, ...patch } }));

  const models = useModels();
  const openModels = (kind: string | null) => {
    setKindRequest({ kind, at: Date.now() });
    setView("models");
  };

  /** Puts a model from the model browser into the active project */
  const useModel = (entry: ModelEntry, use: ModelUse) => {
    const name = entry.comfyName;
    const listed = (names: string[] | undefined) => !comfy.state.options || (names ?? []).includes(name);
    if (use === "model" || use === "vae") {
      updateParams(use === "model" ? { model: name } : { vae: name });
      if (!listed(use === "model" ? comfy.state.options?.checkpoints : comfy.state.options?.vaes)) {
        notify("warning", "ComfyUI does not list this file yet. Reload the model lists or restart the backend.");
      }
      setView("generate");
      return;
    }
    const tag = entry.kind === "loras" ? `<lora:${loraTagName(name)}:1>` : `embedding:${loraTagName(name)}`;
    const field = use === "negativePrompt" ? "negativePrompt" : "prompt";
    const current = active.params[field].trimEnd();
    updateParams({ [field]: current ? `${current}, ${tag}` : tag });
    notify("info", `Added ${tag} to the ${use === "negativePrompt" ? "negative prompt" : "prompt"}`);
  };

  const addProject = (kind: ProjectKind, params?: GenerationParams) => {
    projectCounter.current += 1;
    const project = createProject(kind, projectCounter.current);
    if (params) project.params = params;
    else if (comfy.state.options?.checkpoints[0]) project.params.model = comfy.state.options.checkpoints[0];
    setProjects((list) => [...list, project]);
    setActiveId(project.id);
  };

  const closeProject = (id: string) => {
    setProjects((list) => {
      const index = list.findIndex((p) => p.id === id);
      const next = list.filter((p) => p.id !== id);
      if (id === activeId && next.length > 0) setActiveId(next[Math.max(0, index - 1)].id);
      return next;
    });
  };

  /** Connected to the app's own ComfyUI, whose output folder is the gallery */
  const backendStatus = backend.info?.status;
  const ownComfy =
    backendStatus?.phase === "running" &&
    !!backendStatus.url &&
    comfy.state.url.replace(/\/+$/, "") === backendStatus.url.replace(/\/+$/, "");

  /** First 10 characters of the checkpoint's SHA256, hashing the file the first time */
  const modelHashes = useRef(new Map<string, string>());
  const modelHash = async (model: string): Promise<string | null> => {
    const known = modelHashes.current.get(model);
    if (known) return known;
    const find = (list: ModelList) => list.entries.find((e) => e.kind === "checkpoints" && e.comfyName === model);
    let entry = find(await invoke<ModelList>("models_list"));
    if (!entry) return null;
    if (!entry.sha256) {
      notify("info", "Computing the model's hash for the file name (once per model)");
      await models.hash([entry.path]);
      entry = find(await invoke<ModelList>("models_list"));
    }
    const hash = entry?.sha256?.slice(0, 10) ?? null;
    if (hash) modelHashes.current.set(model, hash);
    return hash;
  };

  const generate = async () => {
    const project = active;
    const connection = comfy.state.connection;
    const controller = new AbortController();
    abortRef.current = controller;
    let params = project.params;

    try {
      do {
        const callbacks = {
          signal: controller.signal,
          onProgress: (current: number, total: number, label: string) =>
            setProgress({ projectId: project.id, current, total, label }),
          onPreview: setPreviewUrl,
          onWarning: (message: string) => notify("warning", message),
        };
        setProgress({ projectId: project.id, current: 0, total: 1, label: "Starting" });
        const format = gallery.settings.fileNameFormat;
        let hash: string | null = null;
        if (connection && gallery.available && format.includes("{model_hash}")) {
          hash = await modelHash(params.model).catch(() => null);
          if (hash === null) notify("warning", "The model's hash is not known; the file name uses \"unknown\"");
        }
        const store = (ref: ImageRef, data: Uint8Array, seed: number) =>
          gallery.store(ref, data, formatFileName(format, { seed, modelHash: hash, date: new Date() }));
        const produced = connection
          ? await generateWithComfy(
              connection,
              project.kind,
              params,
              { ...callbacks, store: gallery.available ? store : undefined, outputIsGallery: ownComfy },
              comfy.state.options,
            )
          : await generateSimulated(project.kind, params, callbacks);
        setPreviewUrl(null);
        if (controller.signal.aborted || produced.length === 0) break;

        const nextSeed = params.randomizeSeed ? randomSeed() : null;
        updateProject(project.id, (p) => ({
          ...p,
          outputs: produced,
          selectedOutputId: produced[0].id,
          params: nextSeed !== null ? { ...p.params, seed: nextSeed } : p.params,
        }));
        gallery.addSession(produced.filter((image) => !image.galleryPath));
        params = nextSeed !== null ? { ...params, seed: nextSeed } : params;
      } while (repeatRef.current && !controller.signal.aborted);
    } catch (e) {
      if (!(e instanceof GenerationCancelledError)) notify("error", e instanceof Error ? e.message : String(e));
    } finally {
      abortRef.current = null;
      setPreviewUrl(null);
      setProgress(null);
    }
  };

  const useParameters = (item: GalleryItem) => {
    if (!item.params && !item.recalled) {
      notify("warning", "This image has no parameters that the app can read");
      return;
    }
    updateProject(active.id, (p) => {
      const isI2I = p.kind === "imageToImage";
      if (item.params) {
        // Image to image tabs keep their own input image unless the image says which one it used
        const inputImage = isI2I ? (item.params.inputImage?.url ? item.params.inputImage : p.params.inputImage) : null;
        return {
          ...p,
          params: {
            ...item.params,
            inputImage,
            denoise: isI2I ? (item.kind === "imageToImage" ? item.params.denoise : p.params.denoise) : 1,
            randomizeSeed: false,
          },
        };
      }
      const { denoise, ...recalled } = item.recalled!;
      return {
        ...p,
        params: { ...p.params, ...recalled, ...(isI2I && denoise !== undefined ? { denoise } : {}), randomizeSeed: false },
      };
    });
    setView("generate");
    if (item.recalled) notify("info", "Applied the parameters the image states. Other settings were kept.");
  };

  const sendToImageToImage = (item: GalleryItem) => {
    const target = projects.find((p) => p.kind === "imageToImage");
    const inputImage = inputImageFromItem(item);
    if (target) {
      updateProject(target.id, (p) => ({ ...p, params: { ...p.params, inputImage } }));
      setActiveId(target.id);
    } else {
      addProject("imageToImage", { ...(item.params ?? { ...active.params, ...item.recalled }), inputImage, denoise: 0.7 });
    }
    setView("generate");
  };

  const openFromGallery = (item: GalleryItem) => {
    const image = generatedFromItem(item, active.params);
    updateProject(active.id, (p) => {
      const existing = p.outputs.find((o) => o.id === image.id || (item.path && o.galleryPath === item.path));
      return existing
        ? { ...p, selectedOutputId: existing.id }
        : { ...p, outputs: [image], selectedOutputId: image.id };
    });
    setView("generate");
  };

  const deleteImages = (items: GalleryItem[]) => {
    gallery
      .remove(items)
      .then((n) => {
        if (n < items.length) notify("warning", `Removed ${n} of ${items.length} images`);
        else if (items.some((i) => i.path)) notify("info", n === 1 ? "Moved to the recycle bin" : `Moved ${n} images to the recycle bin`);
      })
      .catch((e) => notify("error", String(e)));
  };

  const activeProgress = progress?.projectId === active.id ? progress : null;
  const connected = comfy.state.status === "connected";

  return (
    <div className="app">
      <TitleBar
        projects={projects}
        activeId={active.id}
        comfy={comfy.state}
        backend={backend.info?.status ?? null}
        view={view}
        onViewChange={(v) => (v === "models" ? openModels(null) : setView(v))}
        onOpenBackend={() => setShowBackend(true)}
        onSelect={setActiveId}
        onClose={closeProject}
        onAdd={(kind) => addProject(kind)}
        onOpenConnection={() => setShowConnection(true)}
        onConnectToggle={() => (connected ? comfy.disconnect() : void comfy.connect(comfy.state.url))}
        onRefreshModels={() => void comfy.refreshOptions().catch((e) => notify("error", String(e)))}
      />
      {view === "models" && (
        <main className="workspace models-workspace">
          <ModelBrowser
            models={models}
            kindRequest={kindRequest}
            onUse={useModel}
            onOpenBackend={() => setShowBackend(true)}
            notify={notify}
          />
        </main>
      )}
      {view === "images" && (
        <main className="workspace models-workspace">
          <ImageBrowser
            gallery={gallery}
            onOpen={openFromGallery}
            onUseParameters={useParameters}
            onSendToImageToImage={sendToImageToImage}
            onDelete={deleteImages}
            notify={notify}
          />
        </main>
      )}
      <main className="workspace" hidden={view !== "generate"}>
        <ConfigPanel
          kind={active.kind}
          params={active.params}
          lists={lists}
          onChange={updateParams}
          onSearchModels={() => openModels("checkpoints")}
        />
        <div className="center-column">
          <Panel title="Prompt" className="prompt-panel">
            <PromptPanel params={active.params} onChange={updateParams} sources={comfy.state.options} />
          </Panel>
          <Panel title="Generate" className="generate-panel">
            <GenerateBar
              progress={progress}
              fitToView={fitToView}
              repeat={repeat}
              gridView={gridView}
              onGenerate={() => void generate()}
              onCancel={() => abortRef.current?.abort()}
              onToggleFit={() => setFitToView((v) => !v)}
              onToggleRepeat={() => setRepeat((v) => !v)}
              onToggleGrid={() => setGridView((v) => !v)}
            />
          </Panel>
        </div>
        <Panel title="Image Output" className="output-panel">
          <ImageOutput
            outputs={active.outputs}
            selectedId={active.selectedOutputId}
            onSelect={(id) => updateProject(active.id, (p) => ({ ...p, selectedOutputId: id }))}
            progress={activeProgress}
            previewUrl={activeProgress ? previewUrl : null}
            fitToView={fitToView}
            gridView={gridView}
          />
        </Panel>
        <Panel title="Gallery" className="gallery-panel">
          <Gallery
            items={gallery.items}
            onOpen={openFromGallery}
            onUseParameters={useParameters}
            onSendToImageToImage={sendToImageToImage}
            onDelete={(item) => deleteImages([item])}
            onBrowse={() => setView("images")}
          />
        </Panel>
      </main>
      {showConnection && (
        <ConnectionDialog
          state={comfy.state}
          onConnect={(url) => void comfy.connect(url)}
          onDisconnect={comfy.disconnect}
          onRefresh={() => void comfy.refreshOptions().catch((e) => notify("error", String(e)))}
          onClose={() => setShowConnection(false)}
        />
      )}
      {showBackend && (
        <BackendDialog
          backend={backend}
          onStart={startBackend}
          onStop={stopBackend}
          onClose={() => setShowBackend(false)}
          notify={notify}
        />
      )}
      <Toasts toasts={toasts} onDismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
    </div>
  );
}
