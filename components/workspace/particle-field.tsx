"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/components/ui";

const GAP = 15;
/** A dot moves under 10px a second, so 15 frames a second look the same as 60. */
const FRAME_MS = 60;
/** How long one imagined layout stays before it melts into the next. */
const LAYOUT_MS = 5_000;

type Box = [x: number, y: number, width: number, height: number];

/** Rough page layouts, as fractions of the pane, that the particles hint at. */
const LAYOUTS: Box[][] = [
  [[0.14, 0.14, 0.72, 0.07], [0.14, 0.28, 0.44, 0.24], [0.62, 0.28, 0.24, 0.24], [0.14, 0.59, 0.72, 0.27]],
  [[0.14, 0.14, 0.17, 0.72], [0.36, 0.14, 0.5, 0.1], [0.36, 0.31, 0.23, 0.25], [0.63, 0.31, 0.23, 0.25], [0.36, 0.63, 0.5, 0.23]],
  [[0.3, 0.17, 0.4, 0.09], [0.24, 0.33, 0.52, 0.05], [0.14, 0.5, 0.21, 0.34], [0.395, 0.5, 0.21, 0.34], [0.65, 0.5, 0.21, 0.34]],
];

function inside(layout: Box[], x: number, y: number): number {
  return layout.some(([left, top, width, height]) =>
    x >= left && x <= left + width && y >= top && y <= top + height,
  )
    ? 1
    : 0;
}

/**
 * A page condensing out of particles, for while the agents build one. With
 * `done` it scatters and fades, uncovering what is behind it.
 */
export function ParticleField({ done = false }: { done?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let colors: [string, string] = ["", ""];
    /** For each layout, which dots are part of its page. */
    let shapes: Uint8Array[] = [];
    let columns = 0;
    let rows = 0;
    let frame = 0;
    let last = 0;

    function measure(): void {
      if (!element || !context) return;
      const ratio = Math.min(window.devicePixelRatio, 2);
      width = element.clientWidth;
      height = element.clientHeight;
      element.width = width * ratio;
      element.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      columns = Math.max(0, Math.ceil((width - GAP / 2) / GAP));
      rows = Math.max(0, Math.ceil((height - GAP / 2) / GAP));
      shapes = LAYOUTS.map((layout) =>
        Uint8Array.from({ length: columns * rows }, (_, index) =>
          inside(
            layout,
            (GAP / 2 + (index % columns) * GAP) / width,
            (GAP / 2 + Math.floor(index / columns) * GAP) / height,
          ),
        ),
      );
      const style = getComputedStyle(element);
      colors = [style.getPropertyValue("--subject"), style.getPropertyValue("--brand")];
    }

    function draw(time: number): void {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      const position = time / LAYOUT_MS;
      const from = shapes[Math.floor(position) % shapes.length];
      const to = shapes[Math.floor(position + 1) % shapes.length];
      const phase = position % 1;
      // Hold a layout for most of its time, then change quickly.
      const blend = Math.max(0, (phase - 0.7) / 0.3);
      const t = time / 1000;
      // Each wave depends on the column or the row, so there is one sine for each of
      // those and none for a dot. The diagonal one is split: sin(a + b).
      const perColumn = Array.from({ length: columns }, (_, column) => {
        const u = (GAP / 2 + column * GAP) / width;
        return {
          wave: Math.sin(u * 7 + t * 1.1),
          sin: Math.sin(u * 6 + t * 1.7),
          cos: Math.cos(u * 6 + t * 1.7),
          drift: Math.cos(u * 12 + t),
        };
      });
      for (let row = 0; row < rows; row += 1) {
        const y = GAP / 2 + row * GAP;
        const v = y / height;
        const rowWave = Math.sin(v * 9 - t * 0.9);
        const rowSin = Math.sin(v * 6);
        const rowCos = Math.cos(v * 6);
        const rowDrift = Math.sin(v * 12 + t * 1.3);
        for (let column = 0; column < columns; column += 1) {
          const index = row * columns + column;
          const shape = from[index] * (1 - blend) + to[index] * blend;
          const { wave, sin, cos, drift } = perColumn[column];
          const energy = (wave + rowWave + sin * rowCos + cos * rowSin + 3) / 6;
          const reach = (1 - shape) * 5 + 1.2;
          context.globalAlpha = 0.1 + energy * (0.22 + shape * 0.62);
          context.fillStyle = colors[energy > 0.52 ? 1 : 0];
          context.beginPath();
          context.arc(
            GAP / 2 + column * GAP + rowDrift * reach,
            y + drift * reach,
            0.7 + energy * (0.7 + shape * 1.7),
            0,
            Math.PI * 2,
          );
          context.fill();
        }
      }
    }

    function loop(time: number): void {
      frame = requestAnimationFrame(loop);
      if (time - last < FRAME_MS) return;
      last = time;
      draw(time);
    }

    measure();
    const observer = new ResizeObserver(() => {
      measure();
      if (still) draw(0);
    });
    observer.observe(element);
    if (!still) frame = requestAnimationFrame(loop);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 size-full transition-[opacity,scale,filter] duration-1000 ease-out",
        done ? "scale-110 opacity-0 blur-sm" : "opacity-100",
      )}
    />
  );
}
