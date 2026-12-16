import { describe, expect, it } from "vitest";
import { createProject } from "../../defaults";
import type { GeneratedImage, StepModule } from "../../types";
import {
  getProjectGenerationState,
  prepareQueuedGeneration,
  removeQueuedJob,
  removeQueuedProject,
} from "../generationQueue";

function makeStep(id: string, enabled: boolean): StepModule {
  return {
    id,
    type: "upscaler",
    enabled,
    expanded: false,
    hiresFix: { scale: 1.5, steps: 12, denoise: 0.5, upscaler: "latent", latentMethod: "nearest-exact" },
    upscaler: { model: "4x-UltraSharp.pth", scale: 2 },
    faceDetailer: {
      detector: "",
      sam: "",
      guideSize: 512,
      maxSize: 1024,
      steps: 20,
      denoise: 0.5,
      threshold: 0.5,
      dilation: 10,
      cropFactor: 3,
      feather: 5,
      cycles: 1,
      prompt: "",
    },
    refiner: { model: "", switchAt: 0.8 },
  };
}

function makeOutput(id: string, seed: number): GeneratedImage {
  const project = createProject("textToImage", 1);
  return {
    id,
    url: "blob:test",
    width: 512,
    height: 512,
    seed,
    batchIndex: 0,
    kind: "textToImage",
    createdAt: 1,
    params: project.params,
  };
}

describe("generationQueue", () => {
  it("snapshots params and randomizes seed when enqueueing an idle project", () => {
    const project = createProject("textToImage", 1);
    project.params.randomizeSeed = true;
    project.params.seed = 42;

    const prepared = prepareQueuedGeneration(project, {
      runningProjectId: null,
      queue: [],
    });

    expect(prepared).not.toBeNull();
    expect(prepared!.job.projectId).toBe(project.id);
    expect(prepared!.job.allSteps).toBe(false);
    expect(prepared!.updatedSeed).toBe(prepared!.job.params.seed);
  });

  it("prevents enqueueing a second job for the same running or queued project", () => {
    const projectA = createProject("textToImage", 1);
    const projectB = createProject("textToImage", 2);

    const firstA = prepareQueuedGeneration(projectA, { runningProjectId: null, queue: [] });
    expect(firstA).not.toBeNull();

    // Same project is currently running
    expect(
      prepareQueuedGeneration(projectA, { runningProjectId: projectA.id, queue: [] }),
    ).toBeNull();

    // Same project is already queued
    expect(
      prepareQueuedGeneration(projectA, { runningProjectId: projectB.id, queue: [firstA!.job] }),
    ).toBeNull();

    // Another project can be queued while projectA is running
    const firstB = prepareQueuedGeneration(projectB, { runningProjectId: projectA.id, queue: [] });
    expect(firstB).not.toBeNull();
    expect(firstB!.job.projectId).toBe(projectB.id);
  });

  it("supports allSteps queueing per project and reuses shown output seed", () => {
    const projectA = createProject("textToImage", 1);
    const projectB = createProject("textToImage", 2);
    projectB.params.randomizeSeed = true;
    projectB.params.modules = [makeStep("s1", false)];
    const shown = makeOutput("img-1", 987654);
    projectB.outputs = [shown];
    projectB.selectedOutputId = shown.id;

    const preparedB = prepareQueuedGeneration(projectB, {
      allSteps: true,
      runningProjectId: projectA.id,
      queue: [],
    });

    expect(preparedB).not.toBeNull();
    expect(preparedB!.job.allSteps).toBe(true);
    expect(preparedB!.job.params.modules[0].enabled).toBe(true);
    expect(preparedB!.job.params.seed).toBe(987654);
    expect(preparedB!.job.params.randomizeSeed).toBe(false);
    expect(preparedB!.updatedSeed).toBeNull();
    // Original project settings are not mutated
    expect(projectB.params.modules[0].enabled).toBe(false);
  });

  it("reports per-project status and queue position", () => {
    const p1 = createProject("textToImage", 1);
    const p2 = createProject("textToImage", 2);
    const p3 = createProject("textToImage", 3);

    const j2 = prepareQueuedGeneration(p2, { runningProjectId: p1.id, queue: [] })!.job;
    const j3 = prepareQueuedGeneration(p3, { runningProjectId: p1.id, queue: [j2] })!.job;
    const queue = [j2, j3];

    expect(getProjectGenerationState(p1.id, p1.id, queue)).toEqual({ status: "running", queuePosition: null });
    expect(getProjectGenerationState(p2.id, p1.id, queue)).toEqual({ status: "queued", queuePosition: 1 });
    expect(getProjectGenerationState(p3.id, p1.id, queue)).toEqual({ status: "queued", queuePosition: 2 });
    expect(getProjectGenerationState("other", p1.id, queue)).toEqual({ status: "idle", queuePosition: null });

    const afterRemoveJob = removeQueuedJob(queue, j2.id);
    expect(getProjectGenerationState(p3.id, p1.id, afterRemoveJob)).toEqual({ status: "queued", queuePosition: 1 });

    const afterRemoveProject = removeQueuedProject(queue, p3.id);
    expect(afterRemoveProject).toEqual([j2]);
  });
});
