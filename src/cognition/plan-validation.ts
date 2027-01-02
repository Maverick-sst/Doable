/**
 * Structural checks a schema cannot express for an execution plan.
 *
 * Frontend and backend engineers run in parallel in one workspace, so a plan
 * is only safe when every file has one owner and no parallel task is assigned
 * the shared root configuration. SCAFFOLD runs first and owns both.
 */
interface PlannedTask {
  id: string;
  filesToCreate: string[];
  filesToModify: string[];
  dependencies: string[];
}

export interface PlanStructure {
  sharedTasks: PlannedTask[];
  frontendTasks: PlannedTask[];
  backendTasks: PlannedTask[];
  executionOrder: { taskIds: string[] }[];
}

const ROOT_CONFIG_PATTERNS: RegExp[] = [
  /^package\.json$/,
  /^(package-lock\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml)$/,
  /^tsconfig(\.[\w-]+)?\.json$/,
  /^[\w.-]+\.config\.(js|cjs|mjs|ts|cts|mts)$/,
  /^\.env\.example$/,
  /^\.gitignore$/,
];

export function normalizePath(path: string): string {
  return path.replace(/^(\.\/)+/, "");
}

/** Root files that configure the whole project and must have one owner. */
export function isRootConfigPath(path: string): boolean {
  const normalized = normalizePath(path);
  return ROOT_CONFIG_PATTERNS.some((pattern) => pattern.test(normalized));
}

function touchedPaths(tasks: PlannedTask[]): Set<string> {
  return new Set(
    tasks
      .flatMap((task) => [...task.filesToCreate, ...task.filesToModify])
      .map(normalizePath),
  );
}

function findDuplicateIds(tasks: PlannedTask[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of tasks) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates];
}

/** Returns one cycle as an ordered id path, or null when the graph is acyclic. */
function findCycle(tasks: PlannedTask[]): string[] | null {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const finished = new Set<string>();

  function visit(id: string, path: string[]): string[] | null {
    const start = path.indexOf(id);
    if (start >= 0) return [...path.slice(start), id];
    const task = byId.get(id);
    if (!task || finished.has(id)) return null;
    for (const dependency of task.dependencies) {
      const cycle = visit(dependency, [...path, id]);
      if (cycle) return cycle;
    }
    finished.add(id);
    return null;
  }

  for (const { id } of tasks) {
    const cycle = visit(id, []);
    if (cycle) return cycle;
  }
  return null;
}

/**
 * Returns every problem at once, phrased as an instruction, because the text
 * goes back to the planner as its retry feedback.
 */
export function findPlanIssues(plan: PlanStructure): string[] {
  const issues: string[] = [];
  const parallelTasks = [...plan.frontendTasks, ...plan.backendTasks];
  const tasks = [...plan.sharedTasks, ...parallelTasks];
  const ids = new Set(tasks.map((task) => task.id));

  for (const id of findDuplicateIds(tasks)) {
    issues.push(`Task id ${id} is used more than once; make ids unique`);
  }

  for (const task of tasks) {
    for (const dependency of task.dependencies) {
      if (!ids.has(dependency)) {
        issues.push(`Task ${task.id} depends on unknown task ${dependency}`);
      }
    }
  }

  const parallelIds = new Set(parallelTasks.map((task) => task.id));
  for (const task of plan.sharedTasks) {
    for (const dependency of task.dependencies) {
      if (parallelIds.has(dependency)) {
        issues.push(
          `Shared task ${task.id} runs first and cannot depend on ${dependency}`,
        );
      }
    }
  }

  for (const phase of plan.executionOrder) {
    for (const id of phase.taskIds) {
      if (!ids.has(id)) issues.push(`executionOrder names unknown task ${id}`);
    }
  }

  const cycle = findCycle(tasks);
  if (cycle) issues.push(`Dependency cycle: ${cycle.join(" -> ")}`);

  const creators = new Map<string, string>();
  for (const task of tasks) {
    for (const path of new Set(task.filesToCreate.map(normalizePath))) {
      const owner = creators.get(path);
      if (owner) {
        issues.push(
          `${path} is created by both ${owner} and ${task.id}; give it one owner`,
        );
      } else {
        creators.set(path, task.id);
      }
    }
  }

  const backendPaths = touchedPaths(plan.backendTasks);
  for (const path of touchedPaths(plan.frontendTasks)) {
    if (backendPaths.has(path)) {
      issues.push(
        `${path} is touched by frontend and backend tasks, which run in ` +
          "parallel; move it to a shared task",
      );
    }
  }

  for (const path of touchedPaths(parallelTasks)) {
    if (isRootConfigPath(path)) {
      issues.push(`${path} is root configuration; move it to a shared task`);
    }
  }

  return issues;
}

/**
 * Shared work that only one engineer needs. Setup runs alone before everyone
 * else, so with a single engineer nothing but the project root is shared.
 */
export function findMisplacedSharedFiles(
  plan: Pick<PlanStructure, "sharedTasks" | "frontendTasks" | "backendTasks">,
): string[] {
  const hasFrontend = plan.frontendTasks.length > 0;
  if (hasFrontend === plan.backendTasks.length > 0) return [];
  const engineer = hasFrontend ? "frontend" : "backend";
  return [...touchedPaths(plan.sharedTasks)]
    // Folders such as .github hold configuration too.
    .filter((path) => path.includes("/") && !path.startsWith("."))
    .map(
      (path) =>
        `${path} is in a shared task, but only the ${engineer} engineer works on ` +
        `this project; move it to a ${engineer} task`,
    );
}
