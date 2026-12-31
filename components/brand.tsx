import type { ReactElement } from "react";
import { cn } from "./ui";

/** The Doable mark: day sliding over night. Takes the text colour around it. */
export function BrandMark({ className }: { className?: string }): ReactElement {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-7 shrink-0", className)}
    >
      <path d="M8 30a22 22 0 0 1 44 0Z" />
      <path d="M12 34h44a22 22 0 0 1-44 0Z" />
    </svg>
  );
}
