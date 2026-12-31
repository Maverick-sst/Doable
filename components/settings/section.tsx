import type { ReactNode } from "react";

export function Section({
  title,
  end,
  children,
}: {
  title: string;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="mt-9">
      <div className="mb-3 flex min-h-6 items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {end}
      </div>
      {children}
    </section>
  );
}

export const ROWS =
  "divide-y divide-line overflow-hidden rounded-2xl border border-line bg-canvas";

export function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-ink">{title}</p>
        {hint ? <p className="truncate text-[12.5px] text-muted">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="mt-2 text-[12.5px] text-danger">
      {children}
    </p>
  ) : null;
}

/** A form that stays out of sight until someone wants it. */
export function Fold({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="mt-3">
      <summary className="w-fit cursor-pointer list-none text-[13px] text-brand hover:underline">
        {label}
      </summary>
      <div className="mt-3 rounded-2xl border border-line bg-canvas p-4">{children}</div>
    </details>
  );
}
