"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { Menu, MenuAction, MenuLink } from "@/components/menu";
import { Button, Spinner } from "@/components/ui";
import { FileTree } from "./file-tree";

const CodeEditor = dynamic(() => import("./code-editor"), {
  ssr: false,
  loading: () => (
    <div className="p-4">
      <Spinner label="Opening the editor" />
    </div>
  ),
});

interface FileMeta {
  id: string;
  path: string;
}

interface FileDetail extends FileMeta {
  content: string;
}

const NO_FILES: FileMeta[] = [];

/** `version` changes when agents may have written files. */
export function CodePane({ projectId, version }: { projectId: string; version: string }) {
  const base = `/api/projects/${projectId}/files`;
  const [files, setFiles] = useState<FileMeta[] | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [file, setFile] = useState<FileDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = file !== null && draft !== file.content;
  const current = useRef({ file, dirty });

  useEffect(() => {
    current.current = { file, dirty };
  });

  const load = useCallback(async (): Promise<void> => {
    const response = await fetch(base, { cache: "no-store" });
    if (response.ok) {
      const data = (await response.json()) as { files: FileMeta[]; folder: string | null };
      setFiles(data.files);
      setFolder(data.folder);
    }
    // Follow an agent's edits to the open file, but never over the user's own.
    const shown = current.current;
    if (!shown.file || shown.dirty) return;
    const reread = await fetch(`${base}/${shown.file.id}`, { cache: "no-store" });
    if (!reread.ok) return;
    const { file: next } = (await reread.json()) as { file: FileDetail };
    if (current.current.file?.id !== next.id || current.current.dirty) return;
    setFile(next);
    setDraft(next.content);
  }, [base]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load, version]);

  const request = useCallback(async (
    path: string,
    init?: RequestInit,
  ): Promise<FileDetail | null> => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${base}${path}`, {
        ...init,
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
      });
      if (response.status === 204) return null;
      const data = (await response.json()) as { file?: FileDetail; error?: string };
      if (!response.ok) throw new Error(data.error ?? "That did not work");
      return data.file ?? null;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work");
      return null;
    } finally {
      setBusy(false);
    }
  }, [base]);

  const open = useCallback(async (id: string): Promise<void> => {
    if (current.current.dirty && !window.confirm("Discard your unsaved edits?")) return;
    const next = await request(`/${id}`);
    if (next) {
      setFile(next);
      setDraft(next.content);
    }
  }, [request]);
  const openFile = useCallback((id: string) => void open(id), [open]);

  async function save(): Promise<void> {
    if (!file) return;
    const saved = await request(`/${file.id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: draft }),
    });
    if (saved) setFile({ ...saved, content: draft });
  }

  async function add(): Promise<void> {
    const path = window.prompt("Path of the new file", "src/")?.trim();
    if (!path) return;
    await request("", { method: "POST", body: JSON.stringify({ path, content: "" }) });
    await load();
  }

  async function remove(): Promise<void> {
    if (!file || !window.confirm(`Delete ${file.path}?`)) return;
    await request(`/${file.id}`, { method: "DELETE" });
    setFile(null);
    await load();
  }

  return (
    <div className="grid h-full grid-cols-[minmax(140px,240px)_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col border-r border-line">
        <div className="flex h-10 shrink-0 items-center justify-between px-3 text-[12px] text-faint">
          <span className="flex-1">Files</span>
          {folder && files?.length ? (
            <Menu
              trigger={
                <button
                  type="button"
                  aria-label="Open in another editor"
                  title="Open in another editor"
                  className="grid size-7 place-items-center rounded-lg hover:bg-hover hover:text-ink"
                >
                  <ExternalIcon className="size-3.5" />
                </button>
              }
            >
              <MenuLink href={`vscode://file${encodeURI(folder)}`} hint="If it is installed here">
                Open in VS Code
              </MenuLink>
              <MenuAction
                hint="A fast reader for large projects. Paste it in a terminal."
                onSelect={() => void navigator.clipboard.writeText(`px0 "${folder}"`)}
              >
                Copy the px0 command
              </MenuAction>
              <MenuAction
                hint={folder}
                onSelect={() => void navigator.clipboard.writeText(folder)}
              >
                Copy the folder path
              </MenuAction>
            </Menu>
          ) : null}
          <button
            type="button"
            aria-label="New file"
            onClick={() => void add()}
            className="grid size-7 place-items-center rounded-lg hover:bg-hover hover:text-ink"
          >
            <PlusIcon className="size-3.5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
          {files?.length === 0 ? (
            <p className="px-2 py-2 text-[12.5px] text-faint">
              No files yet. They show up here as they are written.
            </p>
          ) : (
            <FileTree
              files={files ?? NO_FILES}
              selected={file?.id ?? null}
              onOpen={openFile}
            />
          )}
        </div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col">
        {error ? (
          <p role="alert" className="border-b border-line px-4 py-2 text-[12.5px] text-danger">
            {error}
          </p>
        ) : null}
        {file ? (
          <>
            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-4">
              <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted">
                {file.path}
              </span>
              <button
                type="button"
                aria-label="Delete file"
                disabled={busy}
                onClick={() => void remove()}
                className="grid size-7 place-items-center rounded-lg text-faint hover:bg-hover hover:text-danger"
              >
                <TrashIcon className="size-3.5" />
              </button>
              <Button className="h-7" disabled={busy || !dirty} onClick={() => void save()}>
                Save
              </Button>
            </div>
            <CodeEditor
              key={file.id}
              path={file.path}
              value={draft}
              onChange={setDraft}
              onSave={() => void save()}
            />
          </>
        ) : (
          <p className="m-auto text-[13.5px] text-faint">Choose a file to read or edit it.</p>
        )}
      </div>
    </div>
  );
}
