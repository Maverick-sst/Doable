import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { WorkspaceSnapshotFile } from "@/src/runtime/workspace";

/** Writes a snapshot to a private directory a sandbox can copy from. */
export async function stageSnapshot(
  files: WorkspaceSnapshotFile[],
): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "doable-sandbox-"));
  for (const file of files) {
    const target = path.resolve(directory, file.path);
    if (!target.startsWith(`${directory}${path.sep}`)) {
      throw new Error(`Unsafe workspace path: ${file.path}`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
  }
  return directory;
}
