import { type ReactNode, useEffect, useRef, useState } from "react";
import { type DemosAgentTone, type DemosBot, type DemosBotShape, type DemosSnapshot, parseBotIconSpec } from "../model.ts";
import "./bot-avatar.css";

type BotFaceState = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";

interface SealSpec {
  readonly ground: string;
  readonly rim: string;
  readonly mark: ReactNode;
}

function circlePath(radius: number): string {
  const top = (24 - radius).toFixed(2);
  const span = (radius * 2).toFixed(2);
  const back = (-radius * 2).toFixed(2);
  return `M24 ${top}a${radius} ${radius} 0 1 1 0 ${span}a${radius} ${radius} 0 1 1 0 ${back}Z`;
}

function tabletPath(half: number, corner: number): string {
  const min = (24 - half).toFixed(2);
  const max = (24 + half).toFixed(2);
  const innerMin = (24 - half + corner).toFixed(2);
  const innerMax = (24 + half - corner).toFixed(2);
  const c = corner.toFixed(2);
  return `M${innerMin} ${min}H${innerMax}a${c} ${c} 0 0 1 ${c} ${c}V${innerMax}a${c} ${c} 0 0 1 -${c} ${c}H${innerMin}a${c} ${c} 0 0 1 -${c} -${c}V${innerMin}a${c} ${c} 0 0 1 ${c} -${c}Z`;
}

function polygonPath(sides: number, radius: number, fillet: number, startDeg = -90): string {
  const vertices = Array.from({ length: sides }, (_, index) => {
    const angle = ((startDeg + (360 * index) / sides) * Math.PI) / 180;
    return [24 + Math.cos(angle) * radius, 24 + Math.sin(angle) * radius] as const;
  });
  const parts: string[] = [];
  for (let index = 0; index < sides; index++) {
    const prev = vertices[(index - 1 + sides) % sides] ?? [24, 24];
    const curr = vertices[index] ?? [24, 24];
    const next = vertices[(index + 1) % sides] ?? [24, 24];
    const inX = curr[0] + (prev[0] - curr[0]) * fillet;
    const inY = curr[1] + (prev[1] - curr[1]) * fillet;
    const outX = curr[0] + (next[0] - curr[0]) * fillet;
    const outY = curr[1] + (next[1] - curr[1]) * fillet;
    parts.push(
      `${index === 0 ? "M" : "L"}${inX.toFixed(2)} ${inY.toFixed(2)}Q${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${outX.toFixed(2)} ${outY.toFixed(2)}`,
    );
  }
  return `${parts.join("")}Z`;
}

function rosettePath(lobes: number, radius: number, wave: number): string {
  const samples = lobes * 4;
  const pts = Array.from({ length: samples }, (_, index) => {
    const theta = (index / samples) * Math.PI * 2;
    const r = radius + Math.cos(theta * lobes) * wave;
    return [24 + Math.cos(theta) * r, 24 + Math.sin(theta) * r] as const;
  });
  const mid = (index: number): string => {
    const a = pts[index % samples] ?? [24, 24];
    const b = pts[(index + 1) % samples] ?? [24, 24];
    return `${((a[0] + b[0]) / 2).toFixed(2)} ${((a[1] + b[1]) / 2).toFixed(2)}`;
  };
  return `M${mid(samples - 1)}${pts.map(([x, y], index) => `Q${x.toFixed(2)} ${y.toFixed(2)} ${mid(index)}`).join("")}Z`;
}

function stelePath(inset: number): string {
  const rx = (15.6 - inset).toFixed(2);
  const ry = (14.4 - inset * 0.9).toFixed(2);
  const left = (24 - (15.6 - inset)).toFixed(2);
  const right = (24 + (15.6 - inset)).toFixed(2);
  const archY = (20.2 + inset * 0.25).toFixed(2);
  const base = (41.6 - inset * 0.85).toFixed(2);
  const corner = Math.max(1.2, 2.4 - inset * 0.3);
  const innerLeft = (24 - (15.6 - inset) + corner).toFixed(2);
  const innerRight = (24 + (15.6 - inset) - corner).toFixed(2);
  const bottom = (Number(base) + corner).toFixed(2);
  return `M${left} ${base}V${archY}A${rx} ${ry} 0 0 1 ${right} ${archY}V${base}Q${right} ${bottom} ${innerRight} ${bottom}H${innerLeft}Q${left} ${bottom} ${left} ${base}Z`;
}

const SEALS: Readonly<Record<DemosBotShape, SealSpec>> = {
  tholos: {
    ground: circlePath(20.2),
    rim: circlePath(16.8),
    mark: (
      <>
        <path d="M14.2 20.2L24 13.4L33.8 20.2Z" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round" />
        <circle cx="24" cy="17.3" r="1.15" fill="currentColor" />
        <path
          d="M13.6 20.2h20.8M16.8 20.4v10.6M21.6 20.4v10.6M26.4 20.4v10.6M31.2 20.4v10.6M13.2 31.2h21.6M15 33.8h18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
        />
      </>
    ),
  },
  stylus: {
    ground: tabletPath(19.2, 7.6),
    rim: tabletPath(15.8, 5.2),
    mark: (
      <>
        <path
          d="M14.6 17.6h10.2M14.6 22.6h8.2M14.6 27.6h6.2M14.6 32.6h11.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
        />
        <path d="M24.2 29.6L32.6 15.8" fill="none" stroke="currentColor" strokeWidth="2.15" strokeLinecap="round" />
        <path d="M22.3 32.8l1.1-3.3l2.2 1.3Z" fill="currentColor" />
      </>
    ),
  },
  seal: {
    ground: rosettePath(12, 19.4, 1.05),
    rim: circlePath(15.6),
    mark: (
      <>
        <circle cx="24" cy="19.2" r="4" fill="none" stroke="currentColor" strokeWidth="1.9" />
        <circle cx="24" cy="19.2" r="1.2" fill="currentColor" />
        <path d="M24 23.2v10.6M24 29.2h4.1M24 32.5h2.9" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      </>
    ),
  },
  symbolon: {
    ground: polygonPath(8, 20.8, 0.16, -67.5),
    rim: polygonPath(8, 17.2, 0.16, -67.5),
    mark: (
      <>
        <path
          d="M21.6 14.8a9.2 9.2 0 0 0 0 18.4l1.9-4.6l-1.9-4.6l1.9-4.6Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M26.4 14.8a9.2 9.2 0 0 1 0 18.4l-1.9-4.6l1.9-4.6l-1.9-4.6Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <circle cx="17.5" cy="24" r="1.3" fill="currentColor" />
        <circle cx="30.5" cy="24" r="1.3" fill="currentColor" />
      </>
    ),
  },
  clepsydra: {
    ground: polygonPath(4, 22.8, 0.24, -90),
    rim: polygonPath(4, 18.8, 0.24, -90),
    mark: (
      <>
        <path d="M17.2 15.2h13.6M17.2 32.8h13.6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        <path
          d="M18.6 15.2c0 4.4 5.4 6.6 5.4 8.8s-5.4 4.4-5.4 8.8M29.4 15.2c0 4.4-5.4 6.6-5.4 8.8s5.4 4.4 5.4 8.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <circle cx="24" cy="27.6" r="1.2" fill="currentColor" />
      </>
    ),
  },
  salpinx: {
    ground: circlePath(20.2),
    rim: circlePath(16.8),
    mark: (
      <>
        <circle cx="14.4" cy="24" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M16 24h9.2M25.2 24l6.6-5v10Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M34.6 20.6a5.2 5.2 0 0 1 0 6.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  lampas: {
    ground: rosettePath(8, 19.5, 1.15),
    rim: circlePath(15.6),
    mark: (
      <>
        <path
          d="M24 13.8c3.6 3.5 4.8 6.4 3.4 9.2a4 4 0 0 1-6.8 0c-1.4-2.8-.2-5.7 3.4-9.2Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinejoin="round"
        />
        <path
          d="M18 27.2h12l-1.9 4h-8.2ZM24 31.2v2.8M20.5 34h7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    ),
  },
  stele: {
    ground: stelePath(0),
    rim: stelePath(3.2),
    mark: (
      <>
        <path d="M18 19.6h12M18 23.8h8.8M18 28h12" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
        <circle cx="24" cy="33.6" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.75" />
      </>
    ),
  },
  scrolls: {
    ground: tabletPath(19.2, 9.4),
    rim: tabletPath(15.8, 6.6),
    mark: (
      <>
        <path
          d="M15.4 16.8h17.2M15.4 31.2h17.2M17.8 16.8v14.4M30.2 16.8v14.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
        />
        <path d="M20.6 21.6h6.8M20.6 26h4.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </>
    ),
  },
  olive: {
    ground: circlePath(20.2),
    rim: circlePath(16.8),
    mark: (
      <>
        <path
          d="M21.4 32.8c-5-2-7.4-7-6-12.6c.9-3.5 3.3-6 6.2-7.2M26.6 32.8c5-2 7.4-7 6-12.6c-.9-3.5-3.3-6-6.2-7.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
        />
        <path
          d="M15.4 22.8l3.2-1.5M16.8 27.4l3.2-1.2M32.6 22.8l-3.2-1.5M31.2 27.4l-3.2-1.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <circle cx="24" cy="23.6" r="2" fill="currentColor" />
      </>
    ),
  },
  amphora: {
    ground: polygonPath(6, 21.2, 0.18, -90),
    rim: polygonPath(6, 17.5, 0.18, -90),
    mark: (
      <>
        <path
          d="M21 14.8h6M21.9 14.8v2.6c-3.4 1.7-4.8 4.8-4.2 8.7c.6 3.1 2.4 5.6 4.2 6.9h4.2c1.8-1.3 3.6-3.8 4.2-6.9c.6-3.9-.8-7-4.2-8.7v-2.6M20.8 33.2h6.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M21.5 17.6c-3.2 0-4.6 2.1-3.4 4.6M26.5 17.6c3.2 0 4.6 2.1 3.4 4.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      </>
    ),
  },
  astrolabe: {
    ground: polygonPath(12, 20.6, 0.18, -90),
    rim: circlePath(16.8),
    mark: (
      <>
        <circle cx="24" cy="24" r="8.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M24 13v3.2M24 31.8v3.2M13 24h3.2M31.8 24h3.2M18 30L30 18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <circle cx="24" cy="24" r="1.9" fill="currentColor" />
      </>
    ),
  },
};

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

function renderStatusPip(state: BotFaceState | undefined): ReactNode {
  if (state === "waiting") {
    return (
      <g className="dm-seal-pip">
        <circle className="dm-seal-pip-bg" cx="37.5" cy="37.5" r="5.2" />
        <circle className="dm-seal-pip-fg" cx="35.9" cy="37.5" r="1.05" />
        <circle className="dm-seal-pip-fg" cx="39.1" cy="37.5" r="1.05" />
      </g>
    );
  }
  if (state === "blocked") {
    return (
      <g className="dm-seal-pip">
        <circle className="dm-seal-pip-bg" cx="37.5" cy="37.5" r="5.2" />
        <path className="dm-seal-pip-stroke" d="M37.5 34.9v2.8M37.5 40v.1" />
      </g>
    );
  }
  if (state === "done") {
    return (
      <g className="dm-seal-pip">
        <circle className="dm-seal-pip-bg" cx="37.5" cy="37.5" r="5.2" />
        <path className="dm-seal-pip-stroke" d="M35.2 37.6l1.6 1.6l3.1-3.2" />
      </g>
    );
  }
  return null;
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
  const seal = SEALS[activeShape];
  const hasHalo = shown !== undefined && shown !== "idle";

  return (
    <span className={`dm-bot-glyph ${className}`} data-tone={activeTone} data-shape={activeShape} data-state={shown} aria-hidden="true">
      <svg viewBox="0 0 48 48" className="dm-bot-glyph-svg" aria-hidden="true" focusable="false">
        {hasHalo ? <circle className="dm-seal-halo" cx="24" cy="24" r="22.4" /> : null}
        <path className="dm-seal-ground" d={seal.ground} />
        <path className="dm-seal-rim" d={seal.rim} />
        <g className="dm-seal-mark">{seal.mark}</g>
        {renderStatusPip(shown)}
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
