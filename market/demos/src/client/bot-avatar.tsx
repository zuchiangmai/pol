import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { type DemosAgentTone, type DemosBot, type DemosBotShape, type DemosSnapshot, parseBotIconSpec } from "../model.ts";
import "./bot-avatar.css";

type BotFaceState = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";

type Point = readonly [x: number, y: number];
type Clay = readonly { readonly points: readonly Point[]; readonly r: number }[];

const CENTER: Point = [24, 25];
const RAYS = 48;

function around(count: number, radius: number, from = -90, ry = radius, sweep = 360): readonly Point[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = ((from + (sweep * index) / count) * Math.PI) / 180;
    return [CENTER[0] + Math.cos(angle) * radius, CENTER[1] + Math.sin(angle) * ry] as const;
  });
}

function taper([x1, y1]: Point, r1: number, [x2, y2]: Point, r2: number): Clay {
  return Array.from({ length: 13 }, (_, index) => {
    const mix = index / 12;
    return { points: [[x1 + (x2 - x1) * mix, y1 + (y2 - y1) * mix]], r: r1 + (r2 - r1) * mix };
  });
}

function covers(blob: Clay, x: number, y: number): boolean {
  return blob.some(({ points, r }) => {
    let inside = points.length > 2;
    for (const [index, [ax, ay]] of points.entries()) {
      const [bx, by] = points[(index + 1) % points.length] ?? [ax, ay];
      const [dx, dy] = [bx - ax, by - ay];
      const along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - ax - dx * along, y - ay - dy * along) <= r) return true;
      if (dx * (y - ay) - dy * (x - ax) < 0) inside = false;
    }
    return inside;
  });
}

function outline(blob: Clay): string {
  const rim = Array.from({ length: RAYS }, (_, index): Point => {
    const angle = (index / RAYS) * Math.PI * 2;
    let [near, far] = [0, 34];
    for (let step = 0; step < 12; step++) {
      const mid = (near + far) / 2;
      if (covers(blob, CENTER[0] + Math.cos(angle) * mid, CENTER[1] + Math.sin(angle) * mid)) near = mid;
      else far = mid;
    }
    return [CENTER[0] + Math.cos(angle) * near, CENTER[1] + Math.sin(angle) * near];
  });
  const middle = (index: number) => {
    const [ax, ay] = rim[index % RAYS] ?? CENTER;
    const [bx, by] = rim[(index + 1) % RAYS] ?? CENTER;
    return `${((ax + bx) / 2).toFixed(1)} ${((ay + by) / 2).toFixed(1)}`;
  };
  return `M${middle(RAYS - 1)}${rim.map(([x, y], index) => `Q${x.toFixed(1)} ${y.toFixed(1)} ${middle(index)}`).join("")}Z`;
}

const FIGURES: Readonly<Record<DemosBotShape, { readonly path: string; readonly eyes: Point }>> = {
  tholos: {
    path: outline([{ points: around(16, 16, 180, 21, 191).map(([x, y]) => [x, y + 11] as const), r: 4 }]),
    eyes: [28, 25],
  },
  stylus: { path: outline(taper([24, 28], 16, [22, 7], 2.5)), eyes: [28, 26] },
  seal: { path: outline([{ points: [CENTER], r: 20 }]), eyes: [30, 19] },
  symbolon: {
    path: outline([
      {
        points: [
          [14, 27.5],
          [34, 22.5],
        ],
        r: 12.5,
      },
    ]),
    eyes: [32, 20.5],
  },
  clepsydra: {
    path: outline([{ points: around(4, 17, -151).map(([x, y]) => [x, y] as const), r: 7 }]),
    eyes: [30, 20.5],
  },
  salpinx: {
    path: outline([
      {
        points: [
          [24, 12.5],
          [38, 35.5],
          [10, 35.5],
        ],
        r: 7,
      },
    ]),
    eyes: [27, 27.5],
  },
  lampas: { path: outline(around(4, 11, -57).map((point) => ({ points: [point], r: 10.5 }))), eyes: [27, 22.5] },
  stele: { path: outline([{ points: around(4, 15.6, -135), r: 8.5 }]), eyes: [30, 19.5] },
  scrolls: { path: outline([{ points: around(4, 16.5, -90), r: 6 }]), eyes: [28, 22] },
  olive: { path: outline(taper([18, 28], 15.5, [34, 20], 10.5)), eyes: [31, 20.5] },
  amphora: { path: outline([{ points: around(6, 14.5), r: 6.5 }]), eyes: [29, 20.5] },
  astrolabe: { path: outline(around(4, 18.5).flatMap((tip) => taper(CENTER, 12.5, tip, 3.6))), eyes: [27.5, 22] },
};

const MORPHS = {
  "--dm-face-round": `path("${FIGURES.seal.path}")`,
  "--dm-face-clover": `path("${FIGURES.lampas.path}")`,
  "--dm-face-star": `path("${FIGURES.astrolabe.path}")`,
};

function renderEye(x: number, y: number, width: number, height: number): ReactNode {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="dm-face-eye">
        <rect className="dm-face-lid" x={-width / 2} y={-height / 2} width={width} height={height} rx={width / 2} />
        <path className="dm-face-smile" d={`M${-width * 0.72} 2Q0 -5.4 ${width * 0.72} 2`} />
      </g>
    </g>
  );
}

function facePhase(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 6400;
  return `${-hash}ms`;
}

export function botFaceState(snap: Pick<DemosSnapshot, "active" | "botStatuses">, bot: string): BotFaceState {
  const state = snap.active?.bot === bot ? snap.active.state : snap.botStatuses[bot]?.state;
  return taskFaceState(state);
}

export function taskFaceState(state: string | undefined): BotFaceState {
  if (state === "queued") return "thinking";
  if (state === "running") return "working";
  if (state === "waiting_approval") return "waiting";
  if (state === "failed") return "blocked";
  return state === "done" ? "done" : "idle";
}

function useSettledState(state: BotFaceState | undefined): BotFaceState | undefined {
  const last = useRef(state);
  const [cheering, setCheering] = useState(false);
  useEffect(() => {
    const before = last.current;
    last.current = state;
    if (state !== "done" || (before !== "working" && before !== "thinking")) return;
    setCheering(true);
    const timer = setTimeout(() => setCheering(false), 1400);
    return () => {
      clearTimeout(timer);
      setCheering(false);
    };
  }, [state]);
  return state === "done" && !cheering ? "idle" : state;
}

export function BotAvatar({
  bot,
  shape,
  tone,
  state,
  className = "dm-bot-svg",
}: {
  readonly bot?: Pick<DemosBot, "id" | "icon">;
  readonly shape?: DemosBotShape;
  readonly tone?: DemosAgentTone;
  readonly state?: BotFaceState;
  readonly className?: string;
}): ReactNode {
  const resolved = bot ? parseBotIconSpec(bot) : { shape: shape ?? "seal", tone: tone ?? "aegean" };
  const activeShape = shape ?? resolved.shape;
  const activeTone = tone ?? resolved.tone;
  const shown = useSettledState(state);
  const figure = FIGURES[activeShape];
  const moving = shown === "thinking" || shown === "working";
  const motion = {
    "--dm-face-phase": facePhase(bot?.id ?? activeShape),
    ...(moving ? { ...MORPHS, "--dm-face-own": `path("${figure.path}")` } : {}),
  } as CSSProperties;

  return (
    <span
      className={`dm-bot-glyph ${className}`}
      data-tone={activeTone}
      data-shape={activeShape}
      data-state={shown}
      style={motion}
      aria-hidden="true"
    >
      <svg viewBox="0 0 48 48" className="dm-bot-glyph-svg" aria-hidden="true" focusable="false">
        <g className="dm-face-body">
          <path className="dm-face-shape" d={figure.path} />
          <g transform={`translate(${figure.eyes[0]} ${figure.eyes[1]})`}>
            <g className="dm-face-eyes">
              {renderEye(-4.3, 0.7, 4.8, 10.6)}
              {renderEye(4.3, -0.7, 3.8, 9)}
            </g>
          </g>
        </g>
      </svg>
    </span>
  );
}

export function GroupAvatar({
  memberBots,
  ownerInitials,
  className = "",
}: {
  readonly memberBots: readonly Pick<DemosBot, "id" | "icon">[];
  readonly ownerInitials: string;
  readonly className?: string;
}): ReactNode {
  const first = memberBots[0];
  const second = memberBots[1];
  return (
    <span className={`dm-group-avatar${className ? ` ${className}` : ""}`} aria-hidden="true">
      <span className="dm-group-owner">{ownerInitials}</span>
      {first && second ? (
        <>
          <span className="dm-group-member" data-slot="left">
            <BotAvatar bot={first} className="dm-group-bot-svg" />
          </span>
          <span className="dm-group-member" data-slot="right">
            <BotAvatar bot={second} className="dm-group-bot-svg" />
          </span>
        </>
      ) : first ? (
        <span className="dm-group-member" data-slot="single">
          <BotAvatar bot={first} className="dm-group-bot-svg" />
        </span>
      ) : (
        <>
          <span className="dm-group-member" data-slot="left">
            <BotAvatar shape="tholos" tone="charcoal" className="dm-group-bot-svg" />
          </span>
          <span className="dm-group-member" data-slot="right">
            <BotAvatar shape="seal" tone="aegean" className="dm-group-bot-svg" />
          </span>
        </>
      )}
    </span>
  );
}
