import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackendDialog } from "./components/BackendDialog";
import { ConfigPanel } from "./components/ConfigPanel";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { CloseDialog } from "./components/CloseDialog";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { Panel } from "./components/Controls";
import { Gallery, GALLERY_DRAG_TYPE } from "./components/Gallery";
import { ImageViewer } from "./components/ImageViewer";
import { GenerateBar } from "./components/GenerateBar";
import { ModelBrowser, type ModelUse } from "./components/ModelBrowser";
import { ImageOutput } from "./components/ImageOutput";
import { PromptPanel } from "./components/PromptPanel";
import { ProjectTabs } from "./components/ProjectTabs";
import { ImageBrowser } from "./components/ImageBrowser";
import { HelpDialog } from "./components/HelpDialog";
import { QueueDialog } from "./components/QueueDialog";
import { TitleBar, type View } from "./components/TitleBar";
import { Toasts, type Toast } from "./components/Toasts";
import { ContextMenu, type ContextMenuState } from "./components/ContextMenu";
import { imageMenuItems } from "./components/imageMenu";
import { createProject, inferClipType, newId, STEP_MODULE_LABELS } from "./defaults";
import { GenerationCancelledError } from "./lib/comfy/connection";
import { isAnimaWorkflow } from "./lib/comfy/workflow";
import { generateSimulated, generateWithComfy, type StoredImage } from "./lib/generation";
import {
  getProjectGenerationState,
  prepareQueuedGeneration,
  removeQueuedJob,
  removeQueuedProject,
  type QueuedGeneration,
} from "./lib/generationQueue";
import { useBackend } from "./lib/backend";
import {
  a1111Parameters,
  filenamePrefix,
  formatFolder,
  formatFileName,
  inputImageFromItem,
  itemFromFile,
  itemFromGenerated,
  mergeRecalledParams,
  type GalleryFile,
  useGallery,
  type GalleryItem,
} from "./lib/gallery";
import { useModels, type ModelEntry, type ModelList } from "./lib/models";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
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
  const [generationQueue, setGenerationQueue] = useState<QueuedGeneration[]>([]);
  const [runningJob, setRunningJob] = useState<QueuedGeneration | null>(null);
  const [showConnection, setShowConnection] = useState(false);
  const [showBackend, setShowBackend] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [view, setView] = useState<View>("generate");
  const [kindRequest, setKindRequest] = useState<{ kind: string | null; at: number }>({ kind: null, at: 0 });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [viewing, setViewing] = useState<GalleryItem | null>(null);
  const [confirmDeleteImages, setConfirmDeleteImages] = useState<GalleryItem[] | null>(null);
  const closeViewer = useCallback(() => setViewing(null), []);
  const [dropOver, setDropOver] = useState(false);
  const fileOverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const runningJobRef = useRef<QueuedGeneration | null>(null);
  runningJobRef.current = runningJob;
  const generationQueueRef = useRef<QueuedGeneration[]>(generationQueue);
  generationQueueRef.current = generationQueue;
  const isProcessingQueueRef = useRef(false);
  const projectCounter = useRef(1);

  const comfy = useComfy();
  const lists = useMemo(() => getOptionLists(comfy.state.options), [comfy.state.options]);
  const active = projects.find((p) => p.id === activeId) ?? projects[0];
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const activeIdRef = useRef(active.id);
  activeIdRef.current = active.id;
  const comfyStateRef = useRef(comfy.state);
  comfyStateRef.current = comfy.state;
  const toastTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** First 10 characters of the model's SHA256; cached by `kind:comfyName` */
  const modelHashes = useRef(new Map<string, string>());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const notify = useCallback((kind: Toast["kind"], message: string) => {
    const id = newId("toast");
    setToasts((t) => [...t, { id, kind, message }]);
    const timer = setTimeout(() => {
      toastTimers.current.delete(id);
      setToasts((t) => t.filter((x) => x.id !== id));
    }, TOAST_DURATION_MS);
    toastTimers.current.set(id, timer);
  }, []);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      clearTimeout(fileOverTimer.current);
    };
  }, []);

  const backend = useBackend();
  const gallery = useGallery();
  const galleryRef = useRef(gallery);
  galleryRef.current = gallery;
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

  const restartBackend = useCallback(async () => {
    try {
      disconnectComfy();
      await backend.stop();
      await connectComfy(await backend.start());
    } catch (e) {
      notify("error", String(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend.start, backend.stop, connectComfy, disconnectComfy, notify]);

  // Models added or removed: invalidate cached hashes and let ComfyUI list them again
  const refreshOptionsRef = useRef(comfy.refreshOptions);
  refreshOptionsRef.current = comfy.refreshOptions;
  useEffect(() => {
    if (!isTauri()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unlisten = listen("models-changed", () => {
      modelHashes.current.clear();
      if (comfyStateRef.current.status !== "connected") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (comfyStateRef.current.status === "connected") {
          void refreshOptionsRef.current().catch(() => undefined);
        }
      }, 1500);
    });
    return () => {
      clearTimeout(timer);
      void unlisten.then((f) => f());
    };
  }, []);

  // Show the window after the first render so restored size/position and dark theme are ready
  useEffect(() => {
    if (!isTauri()) return;
    const id = requestAnimationFrame(() => void getCurrentWindow().show());
    return () => cancelAnimationFrame(id);
  }, []);

  // The window was closed while ComfyUI runs: ask whether to stop it (the Rust side kept the window open)
  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen("close-requested", () => setAskClose(true));
    return () => void unlisten.then((f) => f());
  }, []);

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

  // Pick defaults for projects without a model once ComfyUI lists them, and auto-detect diffusion models
  useEffect(() => {
    const opts = comfy.state.options;
    if (!opts) return;
    setProjects((list) => {
      let changed = false;
      const next = list.map((p) => {
        if (
          !isAnimaWorkflow(p.params.workflow) &&
          p.params.model &&
          !opts.checkpoints.includes(p.params.model) &&
          opts.diffusionModels.includes(p.params.model)
        ) {
          changed = true;
          const clipType =
            !p.params.clipType || p.params.clipType === "stable_diffusion"
              ? inferClipType(p.params.model, p.params.textEncoder)
              : p.params.clipType;
          return {
            ...p,
            params: {
              ...p.params,
              workflow: "anima",
              clipType,
            },
          };
        }
        if (!p.params.model) {
          if (opts.checkpoints[0]) {
            changed = true;
            return { ...p, params: { ...p.params, model: opts.checkpoints[0] } };
          }
          if (opts.diffusionModels[0]) {
            changed = true;
            return {
              ...p,
              params: {
                ...p.params,
                workflow: "anima",
                model: opts.diffusionModels[0],
                clipType: inferClipType(opts.diffusionModels[0]),
              },
            };
          }
        }
        return p;
      });
      return changed ? next : list;
    });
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
    const opts = comfy.state.options;
    const listed = (names: string[] | undefined) => !opts || (names ?? []).includes(name);
    if (use === "model" || use === "vae") {
      updateParams(
        use === "model"
          ? {
              model: name,
              ...(isAnimaWorkflow(active.params.workflow)
                ? { workflow: "auto", textEncoder: "", vae: "", clipType: "stable_diffusion" }
                : {}),
            }
          : { vae: name },
      );
      if (!listed(use === "model" ? opts?.checkpoints : opts?.vaes)) {
        notify("warning", "ComfyUI does not list this file yet. Reload the model lists or restart the backend.");
      }
      setView("generate");
      return;
    }
    if (use === "animaModel") {
      const wasAnima = isAnimaWorkflow(active.params.workflow);
      const textEncoder =
        wasAnima || (active.params.textEncoder && lists.animaTextEncoders.some((o) => o.value === active.params.textEncoder))
          ? active.params.textEncoder
          : "";
      const vae =
        wasAnima ||
        (active.params.vae &&
          lists.animaVaes.some((o) => o.value === active.params.vae) &&
          !/sdxl|vae-ft-mse/i.test(active.params.vae))
          ? active.params.vae
          : "";
      const wasAutoType = !wasAnima || active.params.clipType === inferClipType(active.params.model, active.params.textEncoder);
      updateParams({
        workflow: "anima",
        model: name,
        textEncoder,
        vae,
        ...(wasAutoType ? { clipType: inferClipType(name, textEncoder) } : {}),
      });
      if (!listed(opts?.diffusionModels)) {
        notify("warning", "ComfyUI does not list this file yet. Reload the model lists or restart the backend.");
      }
      setView("generate");
      return;
    }
    if (use === "textEncoder") {
      const autoClipType =
        isAnimaWorkflow(active.params.workflow) &&
        active.params.clipType === inferClipType(active.params.model, active.params.textEncoder);
      updateParams({
        textEncoder: name,
        ...(autoClipType ? { clipType: inferClipType(active.params.model, name) } : {}),
      });
      if (!listed(opts?.textEncoders)) {
        notify("warning", "ComfyUI does not list this file yet. Reload the model lists or restart the backend.");
      }
      setView("generate");
      return;
    }
    const tag = entry.kind === "loras" ? `<lora:${loraTagName(name)}:1>` : `<embedding:${loraTagName(name)}>`;
    const field = use === "negativePrompt" ? "negativePrompt" : "prompt";
    const current = active.params[field].trimEnd();
    updateParams({ [field]: current ? `${current}, ${tag}` : tag });
    notify("info", `Added ${tag} to the ${use === "negativePrompt" ? "negative prompt" : "prompt"}`);
  };

  const addProject = (kind: ProjectKind, params?: GenerationParams) => {
    projectCounter.current += 1;
    const project = createProject(kind, projectCounter.current);
    const opts = comfyStateRef.current.options;
    if (params) project.params = params;
    else if (opts?.checkpoints[0]) project.params.model = opts.checkpoints[0];
    else if (opts?.diffusionModels[0]) {
      project.params.workflow = "anima";
      project.params.model = opts.diffusionModels[0];
      project.params.clipType = inferClipType(opts.diffusionModels[0]);
    }
    projectsRef.current = [...projectsRef.current, project];
    setProjects((list) => [...list, project]);
    activeIdRef.current = project.id;
    setActiveId(project.id);
  };

  const collectReferencedBlobUrls = (list: Project[], galleryItems: GalleryItem[]) => {
    const used = new Set<string>();
    const add = (url: string | undefined | null) => {
      if (url?.startsWith("blob:")) used.add(url);
    };
    for (const p of list) {
      for (const out of p.outputs) add(out.url);
      add(p.params.inputImage?.url);
      for (const addon of p.params.addons) {
        add(addon.controlNet.image?.url);
        add(addon.ipAdapter.image?.url);
      }
    }
    for (const item of galleryItems) {
      if (!item.path) add(item.url);
    }
    return used;
  };

  const revokeUnusedBlobUrls = (candidates: string[], nextProjects: Project[]) => {
    const blobs = candidates.filter((u) => u.startsWith("blob:"));
    if (blobs.length === 0) return;
    const stillUsed = collectReferencedBlobUrls(nextProjects, galleryRef.current.items);
    for (const url of new Set(blobs)) {
      if (!stillUsed.has(url)) URL.revokeObjectURL(url);
    }
  };

  const closeProject = (id: string) => {
    if (runningJobRef.current?.projectId === id) {
      abortRef.current?.abort();
    }
    setGenerationQueue((q) => removeQueuedProject(q, id));
    setProjects((list) => {
      const index = list.findIndex((p) => p.id === id);
      const removed = index >= 0 ? list[index] : null;
      const next = list.filter((p) => p.id !== id);
      if (removed) {
        revokeUnusedBlobUrls(
          removed.outputs.map((o) => o.url),
          next,
        );
      }
      if (id === activeId && next.length > 0) setActiveId(next[Math.max(0, index - 1)].id);
      return next;
    });
  };

  const reorderProjects = useCallback((fromId: string, toId: string, position: "before" | "after") => {
    if (fromId === toId) return;
    setProjects((list) => {
      const fromIndex = list.findIndex((p) => p.id === fromId);
      const toIndex = list.findIndex((p) => p.id === toId);
      if (fromIndex < 0 || toIndex < 0) return list;
      const next = [...list];
      const [moved] = next.splice(fromIndex, 1);
      const adjustedTarget = next.findIndex((p) => p.id === toId);
      const insertAt = position === "before" ? adjustedTarget : adjustedTarget + 1;
      next.splice(insertAt, 0, moved);
      return next;
    });
  }, []);

  /** Connected to the app's own ComfyUI, whose output folder is the gallery */
  const backendStatus = backend.info?.status;
  const ownComfy =
    backendStatus?.phase === "running" &&
    !!backendStatus.url &&
    comfy.state.url.replace(/\/+$/, "") === backendStatus.url.replace(/\/+$/, "");

  /** First 10 characters of the model's SHA256; with `compute`, hashing the file the first time */
  const modelHash = async (model: string, workflow: string, compute = true): Promise<string | null> => {
    const kind = isAnimaWorkflow(workflow) ? "diffusion_models" : "checkpoints";
    const cacheKey = `${kind}:${model}`;
    const known = modelHashes.current.get(cacheKey);
    if (known) return known;
    const find = (list: ModelList) => list.entries.find((e) => e.kind === kind && e.comfyName === model);
    let entry = find(await invoke<ModelList>("models_list"));
    if (!entry) return null;
    if (!entry.sha256 && !compute) return null;
    if (!entry.sha256) {
      notify("info", "Computing the model's hash for the file name (once per model)");
      await models.hash([entry.path]);
      entry = find(await invoke<ModelList>("models_list"));
    }
    const hash = entry?.sha256?.slice(0, 10) ?? null;
    if (hash) modelHashes.current.set(cacheKey, hash);
    return hash;
  };

  const ownComfyRef = useRef(ownComfy);
  ownComfyRef.current = ownComfy;

  const runQueuedJob = async (job: QueuedGeneration) => {
    const { projectId, kind, params } = job;
    const connection = comfyStateRef.current.connection;
    const currentGallery = galleryRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const shownWarnings = new Set<string>();

    try {
      const callbacks = {
        signal: controller.signal,
        onProgress: (current: number, total: number, label: string) =>
          setProgress({ projectId, current, total, label }),
        onPreview: setPreviewUrl,
        onWarning: (message: string) => {
          if (shownWarnings.has(message)) return;
          shownWarnings.add(message);
          notify("warning", message);
        },
      };
      setProgress({ projectId, current: 0, total: 1, label: "Starting" });
      const format = currentGallery.settings.fileNameFormat;
      let hash: string | null = null;
      if (connection && currentGallery.available) {
        // The file name may need the hash; the A1111 parameters use it only when it is known
        const needed = format.includes("{model_hash}");
        hash = await modelHash(params.model, params.workflow, needed).catch(() => null);
        if (hash === null && needed) notify("warning", "The model's hash is not known; the file name uses \"unknown\"");
      }
      const store = (ref: ImageRef, data: Uint8Array, image: StoredImage) =>
        galleryRef.current.store(
          ref,
          data,
          formatFileName(format, {
            seed: image.seed,
            modelHash: hash,
            date: new Date(),
            prompt: image.prompts.prompt,
            model: image.params.model,
            width: image.width,
            height: image.height,
          }),
          a1111Parameters(kind, image.params, image.prompts, hash),
        );
      const produced = connection
        ? await generateWithComfy(
            connection,
            kind,
            params,
            {
              ...callbacks,
              store: currentGallery.available ? store : undefined,
              outputIsGallery: ownComfyRef.current,
              filenamePrefix: filenamePrefix(new Date(), currentGallery.settings.folderFormat),
            },
            comfyStateRef.current.options,
          )
        : await generateSimulated(kind, params, callbacks);
      setPreviewUrl(null);
      if (!controller.signal.aborted && produced.length > 0) {
        setProjects((list) => {
          const prevProject = list.find((p) => p.id === projectId);
          const next = list.map((p) =>
            p.id === projectId ? { ...p, outputs: produced, selectedOutputId: produced[0].id } : p,
          );
          if (prevProject) {
            revokeUnusedBlobUrls(
              prevProject.outputs.map((o) => o.url),
              next,
            );
          }
          return next;
        });
        galleryRef.current.addSession(produced.filter((image) => !image.galleryPath));
      } else if (produced.length > 0) {
        for (const image of produced) {
          if (image.url.startsWith("blob:")) URL.revokeObjectURL(image.url);
        }
      }
    } catch (e) {
      if (!(e instanceof GenerationCancelledError)) notify("error", e instanceof Error ? e.message : String(e));
    } finally {
      abortRef.current = null;
      setPreviewUrl(null);
      setProgress(null);
    }
  };

  const runQueuedJobRef = useRef(runQueuedJob);
  runQueuedJobRef.current = runQueuedJob;

  useEffect(() => {
    if (isProcessingQueueRef.current || runningJob || generationQueue.length === 0) return;
    const nextJob = generationQueue[0];
    isProcessingQueueRef.current = true;
    setGenerationQueue((q) => removeQueuedJob(q, nextJob.id));
    setRunningJob(nextJob);
    void runQueuedJobRef.current(nextJob).finally(() => {
      isProcessingQueueRef.current = false;
      setRunningJob(null);
    });
  }, [generationQueue, runningJob]);

  /**
   * Enqueues generation with the active project's settings. With `allSteps`, once more with every step of the Steps list
   * turned on (the project's settings are not changed), reusing the seed of the image shown in Image Output.
   */
  const generate = (options: { allSteps?: boolean } = {}) => {
    const project = active;
    const prepared = prepareQueuedGeneration(project, {
      allSteps: options.allSteps,
      runningProjectId: runningJobRef.current?.projectId ?? null,
      queue: generationQueueRef.current,
    });
    if (!prepared) return;
    if (prepared.updatedSeed !== null) {
      const seed = prepared.updatedSeed;
      updateProject(project.id, (p) => ({ ...p, params: { ...p.params, seed } }));
    }
    setGenerationQueue((q) => [...q, prepared.job]);
  };

  const cancelProjectGeneration = (projectId: string) => {
    if (runningJobRef.current?.projectId === projectId) {
      abortRef.current?.abort();
    } else {
      setGenerationQueue((q) => removeQueuedProject(q, projectId));
    }
  };

  const loadItemDetails = async (item: GalleryItem): Promise<GalleryItem> =>
    item.path && !item.detailsLoaded && item.hasParams ? galleryRef.current.loadDetails(item) : item;

  const applyItemParams = (base: GenerationParams, full: GalleryItem, targetKind: ProjectKind): GenerationParams => {
    const isI2I = targetKind === "imageToImage";
    if (full.params) {
      // Image to image tabs keep their own input image unless the image says which one it used
      const inputImage = isI2I ? (full.params.inputImage?.url ? full.params.inputImage : base.inputImage) : null;
      return {
        ...full.params,
        inputImage,
        denoise: isI2I ? (full.kind === "imageToImage" ? full.params.denoise : base.denoise) : 1,
        randomizeSeed: false,
      };
    }
    const { denoise, ...recalled } = full.recalled!;
    const merged = mergeRecalledParams(base, recalled, comfyStateRef.current.options?.diffusionModels);
    return {
      ...merged,
      ...(isI2I ? (denoise !== undefined ? { denoise } : {}) : { inputImage: null, denoise: 1 }),
      randomizeSeed: false,
    };
  };

  const useParameters = (item: GalleryItem) => {
    void (async () => {
      try {
        const full = await loadItemDetails(item);
        if (!full.params && !full.recalled) {
          notify("warning", "This image has no parameters that the app can read");
          return;
        }
        updateProject(activeIdRef.current, (p) => ({ ...p, params: applyItemParams(p.params, full, p.kind) }));
        setView("generate");
        if (full.recalled) notify("info", "Applied the parameters the image states. Other settings were kept.");
      } catch (e) {
        notify("error", String(e));
      }
    })();
  };

  const sendToTextToImage = (item: GalleryItem) => {
    void (async () => {
      try {
        const full = await loadItemDetails(item);
        if (!full.params && !full.recalled) {
          notify("warning", "This image has no parameters that the app can read");
          return;
        }
        const currentProjects = projectsRef.current;
        const currentActive = currentProjects.find((p) => p.id === activeIdRef.current) ?? currentProjects[0];
        const target =
          currentActive.kind === "textToImage"
            ? currentActive
            : currentProjects.find((p) => p.kind === "textToImage");
        if (target) {
          updateProject(target.id, (p) => ({ ...p, params: applyItemParams(p.params, full, "textToImage") }));
          setActiveId(target.id);
        } else {
          addProject("textToImage", applyItemParams(currentActive.params, full, "textToImage"));
        }
        setView("generate");
        if (full.recalled) notify("info", "Applied the parameters the image states. Other settings were kept.");
      } catch (e) {
        notify("error", String(e));
      }
    })();
  };

  const sendToImageToImage = (item: GalleryItem) => {
    void (async () => {
      try {
        const inputImage = inputImageFromItem(item);
        const existing = projectsRef.current.find((p) => p.kind === "imageToImage");
        if (existing) {
          updateProject(existing.id, (p) => ({ ...p, params: { ...p.params, inputImage } }));
          setActiveId(existing.id);
          setView("generate");
          return;
        }
        const full = await loadItemDetails(item);
        const currentProjects = projectsRef.current;
        const target = currentProjects.find((p) => p.kind === "imageToImage");
        if (target) {
          updateProject(target.id, (p) => ({ ...p, params: { ...p.params, inputImage } }));
          setActiveId(target.id);
        } else {
          const currentActive = currentProjects.find((p) => p.id === activeIdRef.current) ?? currentProjects[0];
          const baseParams = full.params
            ? full.params
            : full.recalled
              ? mergeRecalledParams(currentActive.params, full.recalled, comfyStateRef.current.options?.diffusionModels)
              : currentActive.params;
          addProject("imageToImage", { ...baseParams, inputImage, denoise: 0.7 });
        }
        setView("generate");
      } catch (e) {
        notify("error", String(e));
      }
    })();
  };

  const executeDeleteImages = (items: GalleryItem[]) => {
    gallery
      .remove(items)
      .then((n) => {
        if (n < items.length) notify("warning", `Removed ${n} of ${items.length} images`);
        else if (items.some((i) => i.path)) notify("info", n === 1 ? "Moved to the recycle bin" : `Moved ${n} images to the recycle bin`);
      })
      .catch((e) => notify("error", String(e)));
  };

  const deleteImages = (items: GalleryItem[]) => {
    if (items.length === 0) return;
    setConfirmDeleteImages(items);
  };

  // Ctrl+Enter generates from anywhere on the Generate view, and stops the active project's generation/queue while it runs
  const generateRef = useRef(generate);
  generateRef.current = generate;
  const cancelProjectGenerationRef = useRef(cancelProjectGeneration);
  cancelProjectGenerationRef.current = cancelProjectGeneration;
  const onGenerateView = view === "generate";
  useEffect(() => {
    if (!onGenerateView) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.repeat) return;
      e.preventDefault();
      const projectId = activeIdRef.current;
      const state = getProjectGenerationState(
        projectId,
        runningJobRef.current?.projectId ?? null,
        generationQueueRef.current,
      );
      if (state.status !== "idle") cancelProjectGenerationRef.current(projectId);
      else generateRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onGenerateView]);

  /** Renames saved images with the current file name format (date and time of the file) */
  const renameImages = async (items: GalleryItem[]) => {
    const format = gallery.settings.fileNameFormat;
    const known = items.filter((i) => i.path && (i.hasParams || i.params || i.recalled));
    const skipped = items.filter((i) => i.path).length - known.length;
    try {
      const needsHash = format.includes("{model_hash}") && known.some((i) => i.model);
      const hashByKindAndName = new Map<string, string>();
      if (needsHash && isTauri()) {
        const modelList = await invoke<ModelList>("models_list").catch(() => null);
        if (modelList) {
          for (const entry of modelList.entries) {
            if ((entry.kind === "checkpoints" || entry.kind === "diffusion_models") && entry.sha256) {
              const short = entry.sha256.slice(0, 10);
              hashByKindAndName.set(`${entry.kind}:${entry.comfyName}`, short);
              modelHashes.current.set(`${entry.kind}:${entry.comfyName}`, short);
            }
          }
        }
      }
      const lookupHash = (item: GalleryItem): string | null => {
        if (!needsHash || !item.model) return null;
        const wf = item.params?.workflow ?? item.recalled?.workflow;
        const kinds =
          wf && isAnimaWorkflow(wf) ? ["diffusion_models", "checkpoints"] : ["checkpoints", "diffusion_models"];
        for (const kind of kinds) {
          const hit = hashByKindAndName.get(`${kind}:${item.model}`);
          if (hit) return hit;
        }
        return null;
      };
      const renames = known.map((item) => ({
        item,
        name: formatFileName(format, {
          seed: item.seed ?? 0,
          modelHash: lookupHash(item),
          date: new Date(item.createdAt),
          prompt: item.prompt,
          model: item.model,
          width: item.width,
          height: item.height,
        }),
      }));
      const count = await gallery.rename(renames);
      notify(
        "info",
        `Renamed ${count} image${count === 1 ? "" : "s"}` +
          (skipped ? `; ${skipped} without parameters were left as they are` : ""),
      );
    } catch (e) {
      notify("error", String(e));
    }
  };

  /** An image file dropped on the Generate view: its parameters go into the active project */
  const applyDroppedImage = async (file: File) => {
    if (!/\.(png|jpe?g|webp)$/i.test(file.name) && !/^image\/(png|jpeg|webp)$/.test(file.type)) {
      notify("warning", `${file.name} is not a PNG, JPEG or WebP image`);
      return;
    }
    if (!isTauri()) {
      notify("warning", "Reading the parameters of a file needs the desktop app");
      return;
    }
    try {
      type Meta = Omit<GalleryFile, "path" | "file" | "size" | "modified">;
      const meta = await invoke<Meta>("image_metadata", new Uint8Array(await file.arrayBuffer()));
      const item = itemFromFile({ ...meta, path: file.name, file: "", size: file.size, modified: file.lastModified });
      if (!item.params && !item.recalled) {
        notify("warning", `${file.name} has no parameters that the app can read`);
        return;
      }
      useParameters(item);
      if (item.params) notify("info", `Applied the parameters of ${file.name}`);
    } catch (e) {
      notify("error", `Could not read ${file.name}: ${String(e)}`);
    }
  };
  /**
   * Drops on Config and Prompt: an image file, or an image dragged from the Gallery panel, gives its parameters to
   * the project. The hint shows while something is dragged over them (not over an image drop area such as
   * Input Image, which takes the image itself); dragover repeats while dragging, so the hint goes when it stops.
   */
  const paramsDropProps = {
    onDragOver: (e: React.DragEvent) => {
      const types = e.dataTransfer.types;
      if (!types.includes("Files") && !types.includes(GALLERY_DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDropOver(true);
      clearTimeout(fileOverTimer.current);
      fileOverTimer.current = setTimeout(() => setDropOver(false), 200);
    },
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(GALLERY_DRAG_TYPE);
      const file = e.dataTransfer.files[0];
      if (!id && !file) return;
      e.preventDefault();
      clearTimeout(fileOverTimer.current);
      setDropOver(false);
      if (id) {
        const item = gallery.items.find((i) => i.id === id);
        if (item) useParameters(item);
      } else {
        void applyDroppedImage(file);
      }
    },
  };

  /** Right-click menus of the Gallery panel and the Image Output panel */
  const openImageMenu = (item: GalleryItem, e: React.MouseEvent, inGallery: boolean) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: imageMenuItems(item, {
        notify,
        onSendToTextToImage: sendToTextToImage,
        onSendToImageToImage: sendToImageToImage,
        onFavorite: gallery.available
          ? (items, favorite) => void gallery.setFavorite(items, favorite).catch((err) => notify("error", String(err)))
          : undefined,
        onRename: gallery.available ? (items) => void renameImages(items) : undefined,
        onDelete: inGallery ? deleteImages : undefined,
      }),
    });
  };

  /** The Gallery panel shows the folder new images go to (Output) and this session's unsaved images */
  const outputTop = formatFolder(gallery.settings.folderFormat, new Date()).split("/")[0];
  const outputItems = useMemo(
    () => gallery.items.filter((i) => !i.path || i.path.startsWith(`${outputTop}/`)),
    [gallery.items, outputTop],
  );

  const activeGenerationState = getProjectGenerationState(
    active.id,
    runningJob?.projectId ?? null,
    generationQueue,
  );
  const activeProgress =
    progress?.projectId === active.id
      ? progress
      : activeGenerationState.status === "queued"
        ? { projectId: active.id, current: 0, total: 1, label: `Queued (#${activeGenerationState.queuePosition})` }
        : null;
  const activePreviewUrl = progress?.projectId === active.id ? previewUrl : null;
  const queuedProjectIds = useMemo(() => generationQueue.map((j) => j.projectId), [generationQueue]);
  const projectNames = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p.name])), [projects]);
  const connected = comfy.state.status === "connected";

  return (
    <div className="app">
      <TitleBar
        comfy={comfy.state}
        backend={backend.info?.status ?? null}
        view={view}
        onViewChange={setView}
        onOpenBackend={() => setShowBackend(true)}
        onStartBackend={startBackend}
        onStopBackend={stopBackend}
        onOpenSettings={() => setShowSettings(true)}
        onOpenConnection={() => setShowConnection(true)}
        onConnectToggle={() => (connected ? comfy.disconnect() : void comfy.connect(comfy.state.url))}
        onOpenHelp={() => setShowHelp(true)}
      />
      {view === "models" && (
        <main className="workspace models-workspace">
          <ModelBrowser
            models={models}
            kindRequest={kindRequest}
            onUse={useModel}
            onOpenSettings={() => setShowSettings(true)}
            notify={notify}
          />
        </main>
      )}
      {view === "images" && (
        <main className="workspace models-workspace">
          <ImageBrowser
            gallery={gallery}
            onOpen={setViewing}
            onFocusMove={(item) => setViewing((current) => (current ? item : null))}
            onUseParameters={useParameters}
            onSendToTextToImage={sendToTextToImage}
            onSendToImageToImage={sendToImageToImage}
            onDelete={deleteImages}
            onRename={(items) => void renameImages(items)}
            notify={notify}
            onRestartBackend={restartBackend}
          />
        </main>
      )}
      <main className="workspace" hidden={view !== "generate"}>
        <ProjectTabs
          projects={projects}
          activeId={active.id}
          runningProjectId={runningJob?.projectId ?? null}
          queuedProjectIds={queuedProjectIds}
          onSelect={setActiveId}
          onClose={closeProject}
          onAdd={(kind) => addProject(kind)}
          onReorder={reorderProjects}
        />
        <div className="params-area" {...paramsDropProps}>
          <ConfigPanel
            kind={active.kind}
            params={active.params}
            lists={lists}
            onChange={updateParams}
            onSearchModels={(kind) =>
              openModels(kind ?? (isAnimaWorkflow(active.params.workflow) ? "diffusion_models" : "checkpoints"))
            }
          />
          <Panel title="Prompt" className="prompt-panel">
            <PromptPanel params={active.params} onChange={updateParams} sources={comfy.state.options} />
          </Panel>
          {dropOver && <div className="file-drop-hint">Drop an image to use its parameters in this project</div>}
        </div>
        <Panel title="Generate" className="generate-panel">
          <GenerateBar
            status={activeGenerationState.status}
            queuePosition={activeGenerationState.queuePosition}
            queueCount={generationQueue.length}
            batchSize={active.params.batchSize}
            batches={active.params.batches}
            onBatchSizeChange={(batchSize) => updateParams({ batchSize })}
            onBatchesChange={(batches) => updateParams({ batches })}
            onGenerate={() => generate()}
            onGenerateAllSteps={active.params.modules.length > 0 ? () => generate({ allSteps: true }) : undefined}
            allStepsTitle={
              active.params.modules.length === 0
                ? "Generate with every step on: add steps under Config > Steps first"
                : `Generate once with every step on (${active.params.modules
                    .map((m) => STEP_MODULE_LABELS[m.type])
                    .join(", ")})${active.outputs.length ? ", with the seed of the image shown" : ""}. The settings are not changed.`
            }
            onOpenQueue={() => setShowQueue(true)}
            onCancel={() => cancelProjectGeneration(active.id)}
          />
        </Panel>
        <Panel title="Image Output" className="output-panel">
          <ImageOutput
            outputs={active.outputs}
            selectedId={active.selectedOutputId}
            onSelect={(id) => updateProject(active.id, (p) => ({ ...p, selectedOutputId: id }))}
            progress={activeProgress}
            previewUrl={activePreviewUrl}
            onImageMenu={(image, e) =>
              openImageMenu(
                gallery.items.find((i) => image.galleryPath && i.path === image.galleryPath) ?? itemFromGenerated(image),
                e,
                false,
              )
            }
          />
        </Panel>
        <Panel title="Gallery" className="gallery-panel">
          <Gallery
            items={outputItems}
            onOpen={setViewing}
            onFocusMove={(item) => setViewing((current) => (current ? item : null))}
            onUseParameters={useParameters}
            onSendToImageToImage={sendToImageToImage}
            onDelete={(item) => deleteImages([item])}
            onBrowse={() => setView("images")}
            onItemMenu={(item, e) => openImageMenu(item, e, true)}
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
          onClose={() => setShowBackend(false)}
          notify={notify}
        />
      )}
      {askClose && (
        <CloseDialog onCancel={() => setAskClose(false)} onStopping={disconnectComfy} notify={notify} />
      )}
      {showSettings && (
        <SettingsDialog
          backend={backend}
          onRestartBackend={restartBackend}
          onModelsDirChanged={() => {
            modelHashes.current.clear();
            void models.refresh().catch((e) => notify("error", String(e)));
          }}
          onClose={() => setShowSettings(false)}
          notify={notify}
        />
      )}
      {showQueue && (
        <QueueDialog
          client={comfy.state.connection?.client ?? null}
          runningJob={runningJob}
          queuedJobs={generationQueue}
          projectNames={projectNames}
          onCancelRunning={() => abortRef.current?.abort()}
          onRemoveQueued={(jobId) => setGenerationQueue((q) => removeQueuedJob(q, jobId))}
          onClearQueued={() => setGenerationQueue([])}
          onClose={() => setShowQueue(false)}
          notify={notify}
        />
      )}
      {showHelp && <HelpDialog onClose={() => setShowHelp(false)} />}
      {viewing && <ImageViewer item={viewing} onClose={closeViewer} />}
      {confirmDeleteImages && (
        <ConfirmDialog
          title={confirmDeleteImages.length === 1 ? "Delete image" : "Delete images"}
          message={
            confirmDeleteImages.some((i) => i.path)
              ? confirmDeleteImages.length === 1
                ? `Move "${confirmDeleteImages[0].path?.split("/").pop() ?? "this image"}" to the recycle bin?`
                : `Move ${confirmDeleteImages.length} selected images to the recycle bin?`
              : confirmDeleteImages.length === 1
                ? "Remove this unsaved image from the session?"
                : `Remove ${confirmDeleteImages.length} unsaved images from the session?`
          }
          detail={confirmDeleteImages.some((i) => i.path) ? "You can restore deleted files from the system recycle bin." : undefined}
          confirmLabel={confirmDeleteImages.some((i) => i.path) ? "Move to recycle bin" : "Remove"}
          onConfirm={() => {
            const list = confirmDeleteImages;
            setConfirmDeleteImages(null);
            executeDeleteImages(list);
          }}
          onCancel={() => setConfirmDeleteImages(null)}
        />
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
