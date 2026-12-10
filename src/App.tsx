import { useCallback, useEffect, useRef, useState } from "react";
import { ConfigPanel } from "./components/ConfigPanel";
import { Panel } from "./components/Controls";
import { Gallery } from "./components/Gallery";
import { GenerateBar } from "./components/GenerateBar";
import { ImageOutput } from "./components/ImageOutput";
import { PromptPanel } from "./components/PromptPanel";
import { TitleBar } from "./components/TitleBar";
import { createProject, newId, randomSeed } from "./defaults";
import { fetchBackendStatus, INITIAL_BACKEND_STATUS, type BackendStatus } from "./lib/backend";
import { renderPlaceholder } from "./lib/mockGenerator";
import type { GeneratedImage, GenerationParams, GenerationProgress, Project, ProjectKind } from "./types";

const STEP_INTERVAL_MS = 40;

export function App() {
  const [projects, setProjects] = useState<Project[]>(() => [createProject("textToImage", 1)]);
  const [activeId, setActiveId] = useState(() => projects[0].id);
  const [gallery, setGallery] = useState<GeneratedImage[]>([]);
  const [progress, setProgress] = useState<GenerationProgress | null>(null);
  const [backend, setBackend] = useState<BackendStatus>(INITIAL_BACKEND_STATUS);
  const [fitToView, setFitToView] = useState(true);
  const [repeat, setRepeat] = useState(false);
  const [gridView, setGridView] = useState(false);
  const cancelRef = useRef(false);
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;
  const projectCounter = useRef(1);

  const active = projects.find((p) => p.id === activeId) ?? projects[0];

  useEffect(() => {
    fetchBackendStatus()
      .then(setBackend)
      .catch((e) => setBackend({ ...INITIAL_BACKEND_STATUS, message: String(e) }));
  }, []);

  const updateProject = useCallback((id: string, update: (p: Project) => Project) => {
    setProjects((list) => list.map((p) => (p.id === id ? update(p) : p)));
  }, []);

  const updateParams = (patch: Partial<GenerationParams>) =>
    updateProject(active.id, (p) => ({ ...p, params: { ...p.params, ...patch } }));

  const addProject = (kind: ProjectKind, params?: GenerationParams) => {
    projectCounter.current += 1;
    const project = createProject(kind, projectCounter.current);
    if (params) project.params = params;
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

  /** Simulated generation: steps advance on a timer, then placeholder images are drawn. */
  const generate = async () => {
    const project = active;
    cancelRef.current = false;
    let current = project.params;
    do {
      const params = current;
      let seed = params.seed;
      const produced: GeneratedImage[] = [];

      for (let batch = 0; batch < params.batches && !cancelRef.current; batch++) {
        for (let step = 1; step <= params.steps && !cancelRef.current; step++) {
          setProgress({
            projectId: project.id,
            current: step,
            total: params.steps,
            label: params.batches > 1 ? `Sampling (batch ${batch + 1}/${params.batches})` : "Sampling",
          });
          await new Promise((r) => setTimeout(r, STEP_INTERVAL_MS));
        }
        if (cancelRef.current) break;
        for (let i = 0; i < params.batchSize; i++) {
          const imageSeed = seed + i;
          const image = await renderPlaceholder(params, imageSeed);
          produced.push({
            id: newId("image"),
            ...image,
            seed: imageSeed,
            kind: project.kind,
            createdAt: Date.now(),
            params: { ...params, seed: imageSeed },
          });
        }
        seed += params.batchSize;
      }

      if (produced.length > 0) {
        const nextSeed = params.randomizeSeed ? randomSeed() : null;
        updateProject(project.id, (p) => ({
          ...p,
          outputs: produced,
          selectedOutputId: produced[0].id,
          params: nextSeed !== null ? { ...p.params, seed: nextSeed } : p.params,
        }));
        setGallery((g) => [...produced.slice().reverse(), ...g]);
        current = nextSeed !== null ? { ...params, seed: nextSeed } : params;
      }
    } while (repeatRef.current && !cancelRef.current);
    setProgress(null);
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
    const inputImage = { name: `seed-${image.seed}.png`, url: image.url, width: image.width, height: image.height };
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

  const isBusy = progress !== null;
  const activeProgress = progress?.projectId === active.id ? progress : null;

  return (
    <div className="app">
      <TitleBar
        projects={projects}
        activeId={active.id}
        backend={backend}
        onSelect={setActiveId}
        onClose={closeProject}
        onAdd={(kind) => addProject(kind)}
      />
      <main className="workspace">
        <ConfigPanel kind={active.kind} params={active.params} onChange={updateParams} />
        <div className="center-column">
          <Panel title="Prompt" className="prompt-panel">
            <PromptPanel params={active.params} onChange={updateParams} />
          </Panel>
          <Panel title="Generate" className="generate-panel">
            <GenerateBar
              progress={isBusy ? progress : null}
              fitToView={fitToView}
              repeat={repeat}
              gridView={gridView}
              onGenerate={() => void generate()}
              onCancel={() => (cancelRef.current = true)}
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
    </div>
  );
}
