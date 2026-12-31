import { NextResponse } from "next/server";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { subscribeToProject } from "@/src/runtime/live";

export const dynamic = "force-dynamic";

const KEEP_ALIVE_MS = 20_000;

/** Server-sent events: `ready` once listening, then `changed` without details. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const { id } = await params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  const encoder = new TextEncoder();
  let send: (text: string) => void = () => undefined;
  const unsubscribe = await subscribeToProject(project.id, () =>
    send("event: changed\ndata:\n\n"),
  );
  // 204 tells the browser not to try again; the page keeps polling.
  if (!unsubscribe) return new Response(null, { status: 204 });

  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    void unsubscribe();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      send = (text) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };
      timer = setInterval(() => send(":\n\n"), KEEP_ALIVE_MS);
      request.signal.addEventListener("abort", close);
      if (request.signal.aborted) close();
      send("event: ready\ndata:\n\n");
    },
    cancel: close,
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
