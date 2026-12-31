"use client";

import { useState } from "react";
import { Menu, MenuAction, MenuDivider, MenuLink } from "@/components/menu";

interface GitHubState {
  link: { owner: string; repo: string; htmlUrl: string } | null;
  pushes: { status: string; branch: string }[];
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-4" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

/** Everything that can be done with the project on GitHub, in one place. */
export function GitHubMenu({
  projectId,
  onPush,
}: {
  projectId: string;
  onPush: () => void;
}) {
  const [state, setState] = useState<GitHubState | null>(null);

  async function load(): Promise<void> {
    try {
      const response = await fetch(`/api/projects/${projectId}/github`, {
        cache: "no-store",
      });
      if (response.ok) setState((await response.json()) as GitHubState);
    } catch {
      // The menu still offers to push; the panel explains what is wrong.
    }
  }

  const link = state?.link;
  const pushed = state?.pushes.find((push) => push.status === "COMPLETED");
  const name = link && pushed ? `${link.owner}/${link.repo}` : null;
  const tree = pushed ? `/tree/${pushed.branch}` : "";

  return (
    <Menu
      onOpen={() => void load()}
      trigger={
        <button
          type="button"
          aria-label="GitHub"
          title="GitHub"
          className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"
        >
          <GitHubIcon />
        </button>
      }
    >
      <MenuAction
        onSelect={onPush}
        hint={link ? "To a new branch, after a preview" : "Connect a repository first"}
      >
        {link ? "Push changes" : "Push to GitHub"}
      </MenuAction>
      <MenuDivider />
      <MenuLink
        href={name && `https://codespaces.new/${name}${tree}`}
        hint="A full editor in the cloud"
      >
        Open in Codespaces
      </MenuLink>
      <MenuLink
        href={name && `https://github.dev/${name}${tree}`}
        hint="A light editor in the browser"
      >
        Edit on github.dev
      </MenuLink>
      <MenuLink
        href={name && `https://github.com/${name}/fork`}
        hint="A copy under another account"
      >
        Fork
      </MenuLink>
      <MenuLink href={name && `https://github.com/${name}${tree}`} hint={name ?? undefined}>
        View repository
      </MenuLink>
      {!name ? (
        <p className="px-3 pb-1.5 pt-1 text-[12px] text-faint">
          These open up once the code is on GitHub.
        </p>
      ) : null}
    </Menu>
  );
}
