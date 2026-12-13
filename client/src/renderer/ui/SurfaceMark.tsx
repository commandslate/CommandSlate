// The workspace's own marks for its views, drawn here rather than picked
// from an icon pack, in a 24-unit box. Each is line-drawn in the text colour around it, with one
// part in the theme's accent.
import { useId, type ReactNode } from "react";

import type { PluginGlyph } from "../../shared/plugins.ts";

export type Surface = "projects" | "team" | "insights";

const ACCENT = "var(--cs-accent)";

/** The pane with its prompt, and a second pane behind it. */
function Projects() {
  return (
    <>
      <path d="M8.5 3.5H17.5A3 3 0 0 1 20.5 6.5V15.5" />
      <rect x="3.5" y="7.5" width="13" height="13" rx="3" />
      <path d="M7 12.5L9.3 14.8L7 17.1M11.2 17.1H13" stroke={ACCENT} />
    </>
  );
}

/** Two teammate faces, the nearer one's eyes lit. */
function Team() {
  const gap = useId();
  return (
    <>
      {/* The far face stops short of the near one, so the two never touch. */}
      <mask id={gap} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" stroke="none" />
        <rect x="0.6" y="6.6" width="16.3" height="16.3" rx="6.1" fill="black" stroke="none" />
      </mask>
      <rect x="10" y="3" width="11.5" height="11.5" rx="4" mask={`url(#${gap})`} />
      <path d="M15.4 6.1V7.6M18.3 6.1V7.6" />
      <rect x="2.5" y="8.5" width="12.5" height="12.5" rx="4.2" />
      <path d="M6.8 13.4V16M10.7 13.4V16" stroke={ACCENT} />
    </>
  );
}

/** Three bars on a baseline, the tallest lit. */
function Insights() {
  return (
    <>
      <path d="M3.5 20.5H20.5M6.5 16.5V13.5M11.5 16.5V9.5" />
      <rect x="15" y="4" width="3.6" height="12.5" rx="1.8" fill={ACCENT} stroke="none" />
    </>
  );
}

const MARKS: Record<Surface, () => ReactNode> = { projects: Projects, team: Team, insights: Insights };

/** A plugin page's mark (shared/plugins.ts PluginGlyph), drawn as the app's own are. */
export function GlyphMark(props: { glyph: PluginGlyph; size?: number }) {
  const { glyph } = props;
  const paint = (p: { accent?: boolean; fill?: boolean }) =>
    p.fill ? { fill: p.accent ? ACCENT : "currentColor", stroke: "none" } : p.accent ? { stroke: ACCENT } : {};
  const size = props.size ?? 16;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={size <= 20 ? 1.9 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flex: "none" }}>
      <g transform={glyph.rotate ? `rotate(${glyph.rotate} 12 12)` : undefined}>
        {(glyph.paths ?? []).slice(0, 12).map((p, i) => (
          <path key={`p${i}`} d={p.d} {...paint(p)} />
        ))}
        {(glyph.circles ?? []).slice(0, 12).map((c, i) => (
          <circle key={`c${i}`} cx={c.cx} cy={c.cy} r={c.r} {...paint(c)} />
        ))}
      </g>
    </svg>
  );
}

export function SurfaceMark(props: { surface: Surface; size?: number }) {
  const size = props.size ?? 16;
  const Mark = MARKS[props.surface];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      // A small mark takes a heavier line, so it holds beside its label.
      strokeWidth={size <= 20 ? 1.9 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-mark={props.surface}
      style={{ flex: "none" }}
    >
      <Mark />
    </svg>
  );
}
