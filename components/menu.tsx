"use client";

import * as Dropdown from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";

const ITEM =
  "block w-full cursor-pointer rounded-lg px-3 py-2 text-left outline-none data-[highlighted]:bg-hover data-[disabled]:cursor-default data-[disabled]:text-faint";

/** A menu under a toolbar button. Radix handles focus, arrow keys and Escape. */
export function Menu({
  trigger,
  onOpen,
  children,
}: {
  trigger: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <Dropdown.Root onOpenChange={(open) => open && onOpen?.()}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          sideOffset={6}
          className="z-30 w-64 rounded-2xl border border-line bg-canvas p-1.5 text-[13px] text-ink shadow-[var(--shadow-popover)]"
        >
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function Label({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <>
      {children}
      {hint ? <span className="block text-[12px] text-faint">{hint}</span> : null}
    </>
  );
}

export function MenuAction({
  children,
  hint,
  onSelect,
}: {
  children: ReactNode;
  hint?: string;
  onSelect: () => void;
}) {
  return (
    <Dropdown.Item className={ITEM} onSelect={onSelect}>
      <Label hint={hint}>{children}</Label>
    </Dropdown.Item>
  );
}

/** Without an address yet, the item stays visible but cannot be used. */
export function MenuLink({
  children,
  hint,
  href,
}: {
  children: ReactNode;
  hint?: string;
  href: string | null;
}) {
  if (!href) {
    return (
      <Dropdown.Item className={ITEM} disabled>
        {children}
      </Dropdown.Item>
    );
  }
  return (
    <Dropdown.Item className={ITEM} asChild>
      <a href={href} target="_blank" rel="noreferrer">
        <Label hint={hint}>{children}</Label>
      </a>
    </Dropdown.Item>
  );
}

export function MenuDivider() {
  return <Dropdown.Separator className="my-1 border-t border-line" />;
}
