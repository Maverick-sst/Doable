import { z } from "zod";
import { ArtifactType } from "@prisma/client";
import { findMisplacedSharedFiles, findPlanIssues } from "../plan-validation";

const PATH_REGEX = /^[A-Za-z0-9._\-/]+$/;

const PathSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(PATH_REGEX, "Path contains invalid characters")
  .refine((p) => !p.startsWith("/"), "Path must be relative")
  .refine((p) => !p.includes(".."), "Path cannot contain '..'")
  .refine((p) => !p.includes("//"), "Path cannot contain '//'");

export const DiscoveryRequirementSchema = z.object({
  projectIntent: z.object({
    summary: z.string().min(1),
    domain: z.string().min(1),
    projectType: z.string().min(1),
  }),
  coreFeatures: z.array(z.string()),
  userFlows: z.array(z.string()),
  constraints: z.object({
    technical: z.array(z.string()),
    product: z.array(z.string()),
    business: z.array(z.string()),
  }),
  techStack: z.record(z.string(), z.string().optional()),
  dataEntities: z.array(z.string()),
  authRequirements: z.array(z.string()),
  integrations: z.array(z.string()),
  assumptions: z.array(z.string()),
  knownAmbiguities: z.array(z.string()),
  confidenceScore: z.number().min(0).max(1),
});

export const ArchitectureSpecSchema = z.object({
  projectUnderstanding: z.object({
    oneLiner: z.string().min(1),
    coreValue: z.string().min(1),
    targetUser: z.string().min(1),
    successCriteria: z.array(z.string()).min(1),
  }),
  architectureDecisions: z.object({
    pattern: z.string().min(1),
    reasoning: z.string().min(1),
    tradeoffs: z.array(z.string()).min(1),
  }),
  systemBoundaries: z.object({
    frontend: z.string().min(1),
    backend: z.string().min(1),
    database: z.string().min(1),
    externalServices: z.array(z.string()),
  }),
  majorImplementationAreas: z.array(z.string()).min(1),
  executionStrategy: z.string().min(1),
  risksIdentified: z.array(z.string()),
});

export const ResearchDossierSchema = z.object({
  frameworkRecommendations: z.array(
    z.object({
      name: z.string().min(1),
      version: z.string().min(1),
      justification: z.string().min(1),
      alternatives: z.array(z.string()),
    })
  ).min(1, "Must have at least one framework recommendation"),
  implementationPatterns: z.array(
    z.object({
      area: z.string().min(1),
      recommendedPattern: z.string().min(1),
      codePattern: z.string().min(1),
      reasoning: z.string().min(1),
    })
  ),
  libraryChoices: z.array(
    z.object({
      library: z.string().min(1),
      purpose: z.string().min(1),
      installCommand: z.string().min(1),
      justification: z.string().min(1),
    })
  ),
  technicalFindings: z.array(z.string()),
  risks: z.array(
    z.object({
      description: z.string().min(1),
      severity: z.enum(["low", "medium", "high"]),
      mitigation: z.string().min(1),
    })
  ),
  projectStructure: z.object({
    directories: z.array(z.string()),
    namingConventions: z.string(),
  }),
});

export const ApprovedPRDSchema = z.object({
  validatedRequirements: z.array(
    z.object({
      feature: z.string().min(1),
      acceptanceCriteria: z.array(z.string()).min(1),
      priority: z.enum(["must-have", "should-have", "nice-to-have"]),
      complexity: z.enum(["low", "medium", "high"]),
    })
  ).min(1, "Must have at least one validated requirement"),
  clarifiedScope: z.object({
    inScope: z.array(z.string()).min(1),
    outOfScope: z.array(z.string()),
    deferredToLater: z.array(z.string()),
  }),
  resolvedAmbiguities: z.array(
    z.object({
      ambiguity: z.string().min(1),
      resolution: z.string().min(1),
    })
  ),
  implementationReadyPlan: z.array(
    z.object({
      phase: z.string().min(1),
      description: z.string().min(1),
      deliverables: z.array(z.string()).min(1),
      blockers: z.array(z.string()),
    })
  ).min(1, "Must have at least one implementation phase"),
  estimatedComplexity: z.enum(["low", "medium", "high"]),
  approvalNotes: z.string(),
});

export const ExecutionPlanSchema = z.object({
  frontendTasks: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      filesToCreate: z.array(PathSchema),
      filesToModify: z.array(PathSchema),
      dependencies: z.array(z.string()),
      estimatedLines: z.number(),
      acceptanceCriteria: z.array(z.string()).min(1),
    })
  ).min(1, "Must have at least one frontend task"),
  backendTasks: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      filesToCreate: z.array(PathSchema),
      filesToModify: z.array(PathSchema),
      dependencies: z.array(z.string()),
      estimatedLines: z.number(),
      acceptanceCriteria: z.array(z.string()).min(1),
    })
  ),
  sharedTasks: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      filesToCreate: z.array(PathSchema).default([]),
      filesToModify: z.array(PathSchema).default([]),
      dependencies: z.array(z.string()).default([]),
      acceptanceCriteria: z.array(z.string()).default([]),
    })
  ),
  executionOrder: z.array(
    z.object({
      phase: z.number(),
      taskIds: z.array(z.string()).min(1),
      canParallelize: z.boolean(),
    })
  ).min(1),
  projectStructure: z.object({
    rootFiles: z.array(z.string()),
    directories: z.array(z.string()),
  }),
  dependencyInstallCommands: z.array(z.string()),
}).superRefine((plan, context) => {
  for (const message of findPlanIssues(plan)) {
    context.addIssue({ code: "custom", message });
  }
});

/** Only for new plans: a build that is under way keeps the plan it started with. */
const NewExecutionPlanSchema = ExecutionPlanSchema.superRefine((plan, context) => {
  for (const message of findMisplacedSharedFiles(plan)) {
    context.addIssue({ code: "custom", message });
  }
});

const ChangeTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  filesToCreate: z.array(PathSchema).default([]),
  filesToModify: z.array(PathSchema).default([]),
  filesToDelete: z.array(PathSchema).default([]),
  dependencies: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
});

export const ChangePlanSchema = z.object({
  summary: z.string().min(1),
  sharedTasks: z.array(ChangeTaskSchema).default([]),
  frontendTasks: z.array(ChangeTaskSchema).default([]),
  backendTasks: z.array(ChangeTaskSchema).default([]),
  criteria: z.object({
    add: z.array(
      z.object({
        feature: z.string().min(1),
        acceptanceCriteria: z.array(z.string().min(1)).min(1),
        priority: z.enum(["must-have", "should-have", "nice-to-have"]),
      })
    ).default([]),
    remove: z.array(z.string()).default([]),
  }).default({ add: [], remove: [] }),
}).superRefine((plan, context) => {
  const tasks = [...plan.sharedTasks, ...plan.frontendTasks, ...plan.backendTasks];
  if (tasks.length === 0) {
    context.addIssue({ code: "custom", message: "The plan must have at least one task" });
  }
  // Deleting is touching too, so it counts for file ownership.
  const structure = (list: typeof tasks) =>
    list.map((task) => ({
      ...task,
      filesToModify: [...task.filesToModify, ...task.filesToDelete],
    }));
  for (const message of findPlanIssues({
    sharedTasks: structure(plan.sharedTasks),
    frontendTasks: structure(plan.frontendTasks),
    backendTasks: structure(plan.backendTasks),
    executionOrder: [],
  })) {
    context.addIssue({ code: "custom", message });
  }
});

export type ChangePlan = z.infer<typeof ChangePlanSchema>;

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

export const DeployConfigChangeSchema = z.object({
  build: z.string().min(1).max(500).optional(),
  start: z.string().min(1).max(500).optional(),
  port: z.number().int().min(1024).max(65535).optional(),
  healthPath: z.string().max(200).regex(/^\/(?!\/)/).optional(),
  env: z.record(z.string().regex(ENV_NAME), z.string().max(500)).optional(),
});

export const DeployDiagnosisSchema = z.object({
  rootCause: z.string().min(1).max(2_000),
  owner: z.enum(["config", "code", "platform"]),
  config: DeployConfigChangeSchema.default({}),
  suggestedChange: z.string().max(2_000).default(""),
}).superRefine((diagnosis, context) => {
  if (diagnosis.owner === "config" && Object.keys(diagnosis.config).length === 0) {
    context.addIssue({ code: "custom", message: "A config fault needs a config change" });
  }
  if (diagnosis.owner === "code" && !diagnosis.suggestedChange) {
    context.addIssue({ code: "custom", message: "A code fault needs a suggestedChange" });
  }
});

export type DeployDiagnosis = z.infer<typeof DeployDiagnosisSchema>;

export function validateArtifact(type: ArtifactType, content: unknown): Record<string, unknown> {
  let result;
  switch (type) {
    case ArtifactType.DISCOVERY_REQUIREMENT:
      result = DiscoveryRequirementSchema.safeParse(content);
      break;
    case ArtifactType.ARCHITECTURE_SPEC:
      result = ArchitectureSpecSchema.safeParse(content);
      break;
    case ArtifactType.RESEARCH_DOSSIER:
      result = ResearchDossierSchema.safeParse(content);
      break;
    case ArtifactType.APPROVED_PRD:
      result = ApprovedPRDSchema.safeParse(content);
      break;
    case ArtifactType.EXECUTION_PLAN:
      result = NewExecutionPlanSchema.safeParse(content);
      break;
    case ArtifactType.CHANGE_PLAN:
      result = ChangePlanSchema.safeParse(content);
      break;
    case ArtifactType.DEPLOY_DIAGNOSIS:
      result = DeployDiagnosisSchema.safeParse(content);
      break;
    default:
      throw new Error(`Unsupported artifact validation type: ${type}`);
  }

  if (!result.success) {
    throw new Error(`Artifact validation failed for type ${type}: ${result.error.message}`);
  }

  return result.data as Record<string, unknown>;
}
