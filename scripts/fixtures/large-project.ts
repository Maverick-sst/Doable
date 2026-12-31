import { prisma } from "@/lib/prisma";

const NODES_PER_RUN = 10;

export interface ProjectSize {
  messages: number;
  nodes: number;
  toolCalls: number;
  events: number;
  files: number;
  reports: number;
}

export const LARGE: ProjectSize = {
  messages: 300,
  nodes: 200,
  toolCalls: 4_000,
  events: 8_000,
  files: 400,
  reports: 30,
};

/**
 * A finished project with a long history, written in bulk by the database.
 * Rows look like real ones: read_file results, check output, context sources.
 */
export async function seedLargeProject(
  userId: string,
  id: string,
  size: ProjectSize,
): Promise<void> {
  await prisma.project.deleteMany({ where: { id } });
  await prisma.project.create({
    data: { id, name: id, userId, status: size.nodes > 0 ? "IDLE" : "DISCOVERY" },
  });
  const runs = Math.ceil(size.nodes / NODES_PER_RUN);
  // Earlier rows are older; one run is a minute long.
  const at = (n: string): string => `now() - interval '40 days' + (${n}) * interval '6 seconds'`;

  await prisma.$executeRawUnsafe(
    `INSERT INTO "Message" (id, role, content, "projectId", phase, "createdAt")
     SELECT $1 || '-m' || n, (CASE WHEN n % 2 = 0 THEN 'USER' ELSE 'ASSISTANT' END)::"Role",
       '**Step ' || n || '** changes the \`list\` view:' || E'\\n\\n- sorts by date\\n- keeps '
         || 'the filter\\n\\n| Part | State |\\n|---|---|\\n| UI | done |\\n\\n'
         || repeat('It reads the saved items and shows them. ', 6),
       $1, 'BUILD', ${at("n * 6")}
     FROM generate_series(1, $2::int) n`,
    id, size.messages,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Workflow" (id, "projectId", type, status, "createdAt", "updatedAt")
     SELECT $1 || '-w' || n, $1, (CASE WHEN n % 2 = 0 THEN 'HCR' ELSE 'REPAIR' END)::"WorkflowType",
       'COMPLETED', ${at("n * 10")}, now()
     FROM generate_series(1, $2::int) n`,
    id, runs,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Execution" (id, "workflowId", status, "createdAt", "updatedAt")
     SELECT $1 || '-x' || n, $1 || '-w' || n, 'COMPLETED', ${at("n * 10")}, now()
     FROM generate_series(1, $2::int) n`,
    id, runs,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Node" (id, "executionId", type, status, "order", "startedAt", "finishedAt",
       "createdAt", "updatedAt")
     SELECT $1 || '-n' || n, $1 || '-x' || (n / ${NODES_PER_RUN} + 1),
       (ARRAY['ARCHITECT','RESEARCH','PLANNER','SCAFFOLD','FRONTEND_ENG','BACKEND_ENG','REPAIR',
         'QA','TEST_DESIGNER','WORKER'])[n % 10 + 1]::"NodeType",
       'COMPLETED', n % 10, ${at("n")}, ${at("n + 1")}, ${at("n")}, now()
     FROM generate_series(0, $2::int - 1) n`,
    id, size.nodes,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "ToolCall" (id, "executionId", "nodeId", "idempotencyKey", tool, "argumentsHash",
       subject, status, result, "startedAt", "finishedAt", "createdAt")
     SELECT $1 || '-t' || n, $1 || '-x' || (n % $3::int / ${NODES_PER_RUN} + 1),
       $1 || '-n' || (n % $3::int), $1 || '-k' || n, tool, 'hash', 'src/part-' || n || '.tsx',
       'SUCCEEDED', CASE WHEN tool IN ('read_file', 'run_check')
         THEN repeat('const row = ' || n || ';' || E'\\n', 200) ELSE 'File updated' END,
       ${at("n % $3::int + n * 0.0001")}, ${at("n % $3::int + n * 0.0001 + 0.1")},
       ${at("n % $3::int + n * 0.0001")}
     FROM (SELECT n, (ARRAY['read_file','edit_file','create_file','read_file','run_check'])
       [n % 5 + 1] tool FROM generate_series(1, $2::int) n) calls`,
    id, size.toolCalls, Math.max(size.nodes, 1),
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "RuntimeEvent" (id, "executionId", "nodeId", type, payload, "createdAt")
     SELECT $1 || '-e' || n, $1 || '-x' || (n % $3::int / ${NODES_PER_RUN} + 1),
       $1 || '-n' || (n % $3::int), type, CASE type
         WHEN 'model.usage' THEN '{"model":"mock","promptTokens":9000,"completionTokens":400,
           "cachedPromptTokens":0,"totalTokens":9400}'::jsonb
         WHEN 'context.assembled' THEN jsonb_build_object('budget',
           '{"usedTokens":9000,"limitTokens":24000}'::jsonb, 'sources', (SELECT jsonb_agg(
             jsonb_build_object('kind', 'file', 'label', 'src/part-' || s || '.tsx', 'status',
             'ok', 'inclusion', 'full', 'reason', null)) FROM generate_series(1, 60) s))
         ELSE '{"tool":"read_file"}'::jsonb END,
       ${at("n % $3::int + n * 0.0001")}
     FROM (SELECT n, (ARRAY['model.usage','context.assembled','model.routed','tool.completed'])
       [(n / $3::int) % 4 + 1] type FROM generate_series(1, $2::int) n) events`,
    id, size.events, Math.max(size.nodes, 1),
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "File" (id, path, content, "projectId", size, "createdAt", "updatedAt")
     SELECT $1 || '-f' || n, 'src/area-' || n % 12 || '/part-' || n || '.tsx',
       repeat('export const value = 1;' || E'\\n', 100), $1, 2400, now(), now()
     FROM generate_series(1, $2::int) n`,
    id, size.files,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "VerificationReport" (id, "projectId", status, attempt, steps, evidence, output,
       "createdAt", "updatedAt")
     SELECT $1 || '-r' || n, $1, 'PASSED', 1, (SELECT jsonb_agg(jsonb_build_object('name', name,
         'command', 'npm run ' || name, 'status', 'passed', 'exitCode', 0, 'durationMs', 900,
         'required', true, 'output', repeat(name || ' wrote one more line of its log' || E'\\n', 400)))
         FROM unnest(ARRAY['install','build','test','preview','browser','acceptance']) name),
       jsonb_build_object('browser', jsonb_build_object('available', true, 'title', 'App',
         'domSnapshot', repeat('<p>one more line</p>', 1000))), 'ok', ${at("n * 60")}, now()
     FROM generate_series(1, $2::int) n`,
    id, size.reports,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "AcceptanceCriterion" (id, "projectId", key, position, feature, criterion,
       priority, status, outcome, "createdAt", "updatedAt")
     SELECT $1 || '-c' || n, $1, 'AC' || n, n, 'List', 'Item ' || n || ' stays after a reload',
       'must-have', 'PASSING', 'pass', now(), now()
     FROM generate_series(1, LEAST($2::int, 24)) n`,
    id, size.reports,
  );
}
