"use client";

import { memo } from "react";
import { ChevronIcon } from "@/components/icons";
import { cn } from "@/components/ui";

export interface TreeFile {
  id: string;
  path: string;
}

interface Folder {
  folders: Map<string, Folder>;
  files: { file: TreeFile; name: string }[];
}

function build(files: TreeFile[]): Folder {
  const root: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    const name = parts.pop() ?? file.path;
    let folder = root;
    for (const part of parts) {
      let next = folder.folders.get(part);
      if (!next) {
        next = { folders: new Map(), files: [] };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    folder.files.push({ file, name });
  }
  return root;
}

function Level({
  folder,
  selected,
  onOpen,
}: {
  folder: Folder;
  selected: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <ul className="font-mono text-[12px]">
      {[...folder.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => (
        <li key={name}>
          <details open className="group/folder">
            <summary className="flex list-none items-center gap-1 rounded-lg px-1.5 py-1 text-faint hover:bg-hover hover:text-ink">
              <ChevronIcon className="size-3 shrink-0 [details[open]>summary>&]:rotate-90" />
              <span className="truncate">{name}</span>
            </summary>
            <div className="ml-2.5 border-l border-line pl-1.5">
              <Level folder={child} selected={selected} onOpen={onOpen} />
            </div>
          </details>
        </li>
      ))}
      {folder.files
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(({ file, name }) => (
          <li key={file.id}>
            <button
              type="button"
              title={file.path}
              aria-current={selected === file.id ? "true" : undefined}
              onClick={() => onOpen(file.id)}
              className={cn(
                "w-full truncate rounded-lg px-2 py-1 text-left",
                selected === file.id
                  ? "bg-active text-ink"
                  : "text-muted hover:bg-hover hover:text-ink",
              )}
            >
              {name}
            </button>
          </li>
        ))}
    </ul>
  );
}

/** Memoized, so typing in the editor does not build the tree again. */
export const FileTree = memo(function FileTree({
  files,
  selected,
  onOpen,
}: {
  files: TreeFile[];
  selected: string | null;
  onOpen: (id: string) => void;
}) {
  return <Level folder={build(files)} selected={selected} onOpen={onOpen} />;
});
