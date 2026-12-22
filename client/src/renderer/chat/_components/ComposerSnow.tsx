import { useEffect, useRef, useState, type PointerEvent } from "react";

import { l10n } from "../../l10n.ts";
import { isChristmas, useChatDate } from "../../lib/useChatDate.ts";
import { cell, Snow, span } from "../_lib/snow.ts";
import styles from "./Composer.module.scss";

export function ComposerSnow() {
  const date = useChatDate();
  return date.getFullYear() === 2026 && isChristmas(date) ? <SnowBank /> : null;
}

// The canvas extends below the ledge so loose powder can fall past it.
const overhang = 38;

function paint(ctx: CanvasRenderingContext2D, snow: Snow, height: number) {
  ctx.clearRect(0, -height, span, height + overhang);
  const ice = ctx.createLinearGradient(0, -8, 0, 2);
  ice.addColorStop(0, "#ffffff");
  ice.addColorStop(0.7, "#e6f5ff");
  ice.addColorStop(1, "#92b3d3");
  ctx.fillStyle = ice;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  snow.depth.forEach((depth, i) => {
    const next = snow.depth[i + 1] ?? 0;
    ctx.quadraticCurveTo(i * cell + 1, -depth, (i + 1) * cell, -(depth + next) / 2);
  });
  ctx.lineTo(span, 0);
  ctx.fill();
  ctx.fillStyle = "#f4faff";
  for (const flake of snow.flakes) {
    ctx.globalAlpha = flake.radius * 0.36 * Math.min(1, (height - flake.y) / 30);
    ctx.beginPath();
    ctx.arc(flake.x, -flake.y, flake.radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  for (const grain of snow.grains) {
    ctx.globalAlpha = Math.min(1, (grain.y + 36) / 30);
    ctx.beginPath();
    ctx.arc(grain.x, -grain.y, grain.radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function SnowBank() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [snow] = useState(() => new Snow());
  const wake = useRef(() => {});
  useEffect(() => {
    const surface = canvas.current!;
    const ctx = surface.getContext("2d")!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let height = 0;
    let frame = 0;
    let previous = 0;
    let elapsed = 0;
    let firstPaint = true;

    function tick(now: number) {
      frame = 0;
      // Gentle snowfall needs fewer redraws than a burst of displaced snow.
      if (now - previous < (snow.grains.length ? 15 : 31)) {
        frame = requestAnimationFrame(tick);
        return;
      }
      elapsed += Math.min(100, now - previous);
      previous = now;
      let active = true;
      while (elapsed >= 1000 / 120) {
        active = snow.step(snow.flakes.length ? height : 0);
        elapsed -= 1000 / 120;
      }
      paint(ctx, snow, height);
      if (active) frame = requestAnimationFrame(tick);
    }

    wake.current = () => {
      if (reduced.matches) {
        snow.grains.length = 0;
        // Settle immediately, with a fixed upper bound on work per event.
        for (let i = 0; i < 120; i++) if (!snow.step()) break;
        paint(ctx, snow, height);
      } else if (!frame) {
        previous = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    // CSS sets the canvas size. Match its drawing buffer and collision space.
    function resize() {
      cancelAnimationFrame(frame);
      frame = 0;
      height = surface.clientHeight - overhang;
      surface.width = span * 2;
      surface.height = surface.clientHeight * 2;
      ctx.setTransform(2, 0, 0, 2, 0, height * 2);
      if (height > 58 && !reduced.matches) {
        if (firstPaint) snow.depth.fill(1);
        snow.startFall(height);
      } else {
        snow.flakes.length = 0;
      }
      firstPaint = false;
      wake.current();
    }
    const timeline = surface.closest('[data-part="chat"]')?.querySelector('[data-part="timeline"]');
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === timeline) {
          surface.style.setProperty("--fall-distance", `${Math.max(0, entry.contentRect.height - 58)}px`);
        } else {
          resize();
        }
      }
    });
    if (timeline) observer.observe(timeline);
    observer.observe(surface);
    reduced.addEventListener("change", resize);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", resize);
      cancelAnimationFrame(frame);
    };
  }, [snow]);

  function brush(event: PointerEvent<HTMLButtonElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    snow.brush(((event.clientX - bounds.left) / bounds.width) * span, event.timeStamp);
    wake.current();
  }

  return (
    <button
      type="button"
      className={styles.snow}
      aria-label={l10n.clearSnow}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        brush(event);
      }}
      onPointerMove={(event) => {
        if (event.isPrimary && event.currentTarget.hasPointerCapture(event.pointerId)) brush(event);
      }}
      onLostPointerCapture={() => {
        snow.release();
        wake.current();
      }}
      onClick={(event) => {
        if (event.detail !== 0) return;
        snow.depth.fill(0);
        wake.current();
      }}
    >
      <canvas ref={canvas} aria-hidden />
    </button>
  );
}
