import type { TrackedTask } from "../timedoctor/trackedToday.js";
import type { ForgeProject } from "../../integrations/forge/client.js";
import { logger } from "../../utils/logger.js";

/** A Forge project with the task(s) tracked on it today. */
export interface MatchedCard {
  project: ForgeProject;
  tasks: TrackedTask[];
}

export interface MatchResult {
  matched: MatchedCard[];
  /** Tracked tasks with no Forge project (omitted from the report per spec). */
  unmatchedTasks: TrackedTask[];
}

/** Every Time Doctor task id Forge must be asked about to match these tasks. */
export function idsToLookUp(tasks: TrackedTask[]): string[] {
  return tasks.flatMap((t) => [t.taskId, ...t.siblingTaskIds]);
}

/**
 * Join the tasks tracked today (Time Doctor) with Forge projects.
 *
 * Primary key: the Time Doctor task id Forge ties to the project.
 * Fallback:    a same-named task in the same account is tied to a project
 *              (time was logged on a duplicate of the linked task). Used only
 *              when all such duplicates point to one project.
 *
 * Tasks that land on the same project become one card.
 */
export function matchCards(tasks: TrackedTask[], projects: ForgeProject[]): MatchResult {
  const byTaskId = new Map(projects.map((p) => [p.taskId, p]));
  const cards = new Map<string, MatchedCard>();
  const unmatchedTasks: TrackedTask[] = [];
  let bySibling = 0;

  for (const task of tasks) {
    let project = byTaskId.get(task.taskId);
    if (!project) {
      const candidates = task.siblingTaskIds
        .map((id) => byTaskId.get(id))
        .filter((p): p is ForgeProject => !!p);
      if (new Set(candidates.map((p) => p.projectId)).size === 1) {
        project = candidates[0];
        bySibling++;
      }
    }
    if (!project) {
      unmatchedTasks.push(task);
      continue;
    }
    const card = cards.get(project.projectId) ?? { project, tasks: [] };
    card.tasks.push(task);
    cards.set(project.projectId, card);
  }

  logger.info(
    `Matching: ${tasks.length - unmatchedTasks.length} of ${tasks.length} tasks matched to ` +
      `${cards.size} Forge projects (${bySibling} via a same-named task)`,
  );
  if (unmatchedTasks.length > 0) {
    logger.warn(
      `Not in Forge, left out of the report: ` +
        unmatchedTasks.map((t) => `${t.projectName} / ${t.taskName} (${t.taskId})`).join("; "),
    );
  }

  return { matched: [...cards.values()], unmatchedTasks };
}
