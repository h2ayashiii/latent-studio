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
import { TitleBar } from "./components/TitleBar";
import { Toasts, type Toast } from "./components/Toasts";
import { createProject, newId, randomSeed } from "./defaults";
import { GenerationCancelledError } from "./lib/comfy/connection";
import { generateSimulated, generateWithComfy } from "./lib/generation";
import { useBackend } from "./lib/backend";
import { useModels, type ModelEntry } from "./lib/models";
import { loraTagName } from "./lib/prompt/completion";
import { getOptionLists } from "./lib/optionLists";
import { useComfy } from "./lib/useComfy";
import type { GeneratedImage, GenerationParams, GenerationProgress, Project, ProjectKind } from "./types";

const TOAST_DURATION_MS = 8000;

export function App() {
  const [projects, setProjects] = useState<Project[]>(() => [createProject("textToImage", 1)]);
  const [activeId, setActiveId] = useState(() => projects[0].id);
  const [gallery, setGallery] = useState<GeneratedImage[]>([]);
  const [progress, setProgress] = useState<GenerationProgress | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fitToView, setFitToView] = useState(true);
  const [repeat, setRepeat] = useState(false);
  const [gridView, setGridView] = useState(false);
  const [showConnection, setShowConnection] = useState(false);
  const [showBackend, setShowBackend] = useState(false);
  const [view, setView] = useState<"generate" | "models">("generate");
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
        const produced = connection
          ? await generateWithComfy(connection, project.kind, params, callbacks, comfy.state.options)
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
        setGallery((g) => [...produced.slice().reverse(), ...g]);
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

  const useParameters = (image: GeneratedImage) => {
    updateProject(active.id, (p) => ({
      ...p,
      params: {
        ...image.params,
        // Keep the tab's own input image and denoise when it is image to image
        inputImage: p.kind === "imageToImage" ? p.params.inputImage : null,
        denoise: p.kind === "imageToImage" ? p.params.denoise : 1,
        randomizeSeed: false,
      },
    }));
  };

  const sendToImageToImage = (image: GeneratedImage) => {
    const target = projects.find((p) => p.kind === "imageToImage");
    const inputImage = {
      name: image.source?.filename ?? `seed-${image.seed}.png`,
      url: image.url,
      width: image.width,
      height: image.height,
    };
    if (target) {
      updateProject(target.id, (p) => ({ ...p, params: { ...p.params, inputImage } }));
      setActiveId(target.id);
    } else {
      addProject("imageToImage", { ...image.params, inputImage, denoise: 0.7 });
    }
  };

  const openFromGallery = (image: GeneratedImage) =>
    updateProject(active.id, (p) => ({
      ...p,
      outputs: p.outputs.some((o) => o.id === image.id) ? p.outputs : [image],
      selectedOutputId: image.id,
    }));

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
            images={gallery}
            onOpen={openFromGallery}
            onUseParameters={useParameters}
            onSendToImageToImage={sendToImageToImage}
            onDelete={(image) => setGallery((g) => g.filter((i) => i.id !== image.id))}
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
