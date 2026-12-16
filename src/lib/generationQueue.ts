import { newId, randomSeed } from "../defaults";
import type { GenerationParams, Project, ProjectKind } from "../types";

export interface QueuedGeneration {
  id: string;
  projectId: string;
  projectName: string;
  kind: ProjectKind;
  params: GenerationParams;
  allSteps: boolean;
  enqueuedAt: number;
}

export type ProjectGenerationStatus = "idle" | "running" | "queued";

/**
 * Builds a queued generation job for `project`, snapshotting its parameters.
 * Returns `null` if the project already has a running or queued job (multiple generations
 * within one project use Batch Size / Batches instead).
 * When `randomizeSeed` is active (and not overridden by `allSteps` reusing the shown image's seed),
 * returns `updatedSeed` so the UI immediately reflects the seed that will be used.
 */
export function prepareQueuedGeneration(
  project: Project,
  options: { allSteps?: boolean; runningProjectId: string | null; queue: readonly QueuedGeneration[] },
): { job: QueuedGeneration; updatedSeed: number | null } | null {
  if (
    options.runningProjectId === project.id ||
    options.queue.some((item) => item.projectId === project.id)
  ) {
    return null;
  }

  const allSteps = !!options.allSteps;
  let params = project.params;
  if (allSteps) {
    const shown = project.outputs.find((o) => o.id === project.selectedOutputId) ?? project.outputs[0];
    params = {
      ...params,
      modules: params.modules.map((m) => ({ ...m, enabled: true })),
      ...(shown ? { seed: shown.seed, randomizeSeed: false } : {}),
    };
  }

  let updatedSeed: number | null = null;
  if (params.randomizeSeed) {
    const seed = randomSeed();
    params = { ...params, seed };
    updatedSeed = seed;
  }

  return {
    job: {
      id: newId("queue"),
      projectId: project.id,
      projectName: project.name,
      kind: project.kind,
      params,
      allSteps,
      enqueuedAt: Date.now(),
    },
    updatedSeed,
  };
}

/** Returns a project's current generation status and 1-based queue position if waiting. */
export function getProjectGenerationState(
  projectId: string,
  runningProjectId: string | null,
  queue: readonly QueuedGeneration[],
): { status: ProjectGenerationStatus; queuePosition: number | null } {
  if (runningProjectId === projectId) {
    return { status: "running", queuePosition: null };
  }
  const index = queue.findIndex((item) => item.projectId === projectId);
  if (index >= 0) {
    return { status: "queued", queuePosition: index + 1 };
  }
  return { status: "idle", queuePosition: null };
}

/** Removes a job by id from the waiting queue. */
export function removeQueuedJob(
  queue: readonly QueuedGeneration[],
  jobId: string,
): QueuedGeneration[] {
  return queue.filter((item) => item.id !== jobId);
}

/** Removes any waiting job belonging to `projectId` from the queue. */
export function removeQueuedProject(
  queue: readonly QueuedGeneration[],
  projectId: string,
): QueuedGeneration[] {
  return queue.filter((item) => item.projectId !== projectId);
}
