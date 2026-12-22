import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { type DemosAgentTone, type DemosBot, type DemosBotShape, type DemosSnapshot, parseBotIconSpec } from "../model.ts";
import "./bot-avatar.css";

type BotFaceState = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";

const bg = "var(--dm-face-ground, var(--dm-agent-bg))";
const fg = "var(--dm-face-ink, var(--dm-agent-fg))";
const spark = "var(--dm-face-spark)";

interface Figure {
  readonly body: ReactNode;
  readonly eyes: readonly [x: number, y: number];
  readonly mark?: ReactNode;
}

const mark = { stroke: fg, strokeOpacity: 0.34, strokeWidth: 2, strokeLinecap: "round", fill: "none" } as const;

const FIGURES: Readonly<Record<DemosBotShape, Figure>> = {
  tholos: {
    body: <path d="M24 10.5C35 10.5 43 18 43 29V37C43 42 39.6 45.4 34.6 45.4H13.4C8.4 45.4 5 42 5 37V29C5 18 13 10.5 24 10.5Z" />,
    eyes: [24, 26],
    mark: <path d="M14 40H34" {...mark} />,
  },
  stylus: {
    body: (
      <path d="M15.4 10.5H32.6C38.4 10.5 42.4 14.8 41.7 20.4C40.6 29 34.4 37.6 27.2 44.2C25.3 45.9 22.7 45.9 20.8 44.2C13.6 37.6 7.4 29 6.3 20.4C5.6 14.8 9.6 10.5 15.4 10.5Z" />
    ),
    eyes: [24, 22],
    mark: <path d="M24 34.4V41" {...mark} />,
  },
  seal: {
    body: (
      <path
        transform="translate(24 28) scale(.88) translate(-24 -24)"
        d="M40.45 17.19A7.4 7.4 0 0 1 40.45 30.81A7.4 7.4 0 0 1 30.81 40.45A7.4 7.4 0 0 1 17.19 40.45A7.4 7.4 0 0 1 7.55 30.81A7.4 7.4 0 0 1 7.55 17.19A7.4 7.4 0 0 1 17.19 7.55A7.4 7.4 0 0 1 30.81 7.55A7.4 7.4 0 0 1 40.45 17.19Z"
      />
    ),
    eyes: [24, 27],
  },
  symbolon: {
    body: (
      <path d="M15.6 14.5C19 14.5 21.9 15.8 24 18C26.1 15.8 29 14.5 32.4 14.5A14.6 14.6 0 0 1 32.4 43.7C29 43.7 26.1 42.4 24 40.2C21.9 42.4 19 43.7 15.6 43.7A14.6 14.6 0 0 1 15.6 14.5Z" />
    ),
    eyes: [24, 28],
  },
  clepsydra: {
    body: (
      <path d="M13.4 10.5H34.6C40.2 10.5 42.9 15 40 19.4C37.8 22.8 36.6 25.4 36.6 28C36.6 30.6 37.8 33.1 40 36.5C42.9 40.9 40.2 45.4 34.6 45.4H13.4C7.8 45.4 5.1 40.9 8 36.5C10.2 33.1 11.4 30.6 11.4 28C11.4 25.4 10.2 22.8 8 19.4C5.1 15 7.8 10.5 13.4 10.5Z" />
    ),
    eyes: [24, 23],
    mark: <path d="M17 39.4H31" {...mark} />,
  },
  salpinx: {
    body: (
      <path d="M24 10.5C29.2 10.5 32.4 13.8 33.4 19.2C34.6 26.2 37 31 41.6 36.2C45.4 40.6 43 45.4 37.4 45.4H10.6C5 45.4 2.6 40.6 6.4 36.2C11 31 13.4 26.2 14.6 19.2C15.6 13.8 18.8 10.5 24 10.5Z" />
    ),
    eyes: [24, 28],
    mark: <path d="M14 40H34" {...mark} />,
  },
  lampas: {
    body: (
      <path d="M26.4 11.4C31 17.4 42 22.4 42 32.4C42 40.2 34.2 45.4 24 45.4C13.8 45.4 6 40.2 6 32.4C6 22.4 17 17.4 21.6 11.4C22.8 9.9 25.2 9.9 26.4 11.4Z" />
    ),
    eyes: [24, 31],
  },
  stele: {
    body: <rect x="8.6" y="10.5" width="30.8" height="34.9" rx="10.5" />,
    eyes: [24, 23],
    mark: <path d="M16.5 35H31.5M16.5 39.6H26" {...mark} />,
  },
  scrolls: {
    body: <rect x="9.2" y="13.2" width="29.6" height="29.6" rx="8.4" transform="rotate(45 24 28)" />,
    eyes: [24, 27.5],
  },
  olive: {
    body: <ellipse cx="24" cy="28.4" rx="20.4" ry="14.8" transform="rotate(-16 24 28.4)" />,
    eyes: [25, 27],
  },
  amphora: {
    body: (
      <>
        <path
          d="M14.6 16.2C4.6 13.4 1.4 23 8 27.4M33.4 16.2C43.4 13.4 46.6 23 40 27.4"
          fill="none"
          stroke={bg}
          strokeWidth="3.6"
          strokeLinecap="round"
        />
        <path d="M17.2 10.5H30.8C33.4 10.5 34.4 13 33.2 15C38.2 18.2 41 23.2 41 29C41 38.6 33.8 45.4 24 45.4C14.2 45.4 7 38.6 7 29C7 23.2 9.8 18.2 14.8 15C13.6 13 14.6 10.5 17.2 10.5Z" />
      </>
    ),
    eyes: [24, 26],
    mark: <path d="M15 38.4Q24 42.4 33 38.4" {...mark} />,
  },
  astrolabe: {
    body: (
      <path d="M24 9.6C28 9.6 29.4 16 32.4 19.8C36.2 22.8 42.4 24.2 42.4 28.1C42.4 32 36.2 33.4 32.4 36.4C29.4 40.2 28 46.4 24 46.4C20 46.4 18.6 40.2 15.6 36.4C11.8 33.4 5.6 32 5.6 28.1C5.6 24.2 11.8 22.8 15.6 19.8C18.6 16 20 9.6 24 9.6Z" />
    ),
    eyes: [24, 27.5],
  },
};

function renderFigure({ body, eyes: [x, y], mark: detail }: Figure): ReactNode {
  return (
    <>
      <g className="dm-face-body">
        <g fill={bg}>{body}</g>
        {detail ? <g className="dm-face-glyph">{detail}</g> : null}
        <g className="dm-face-eyes" fill={fg}>
          <rect className="dm-face-eye" x={x - 7.6} y={y - 4.6} width="5" height="9.2" rx="2.5" />
          <rect className="dm-face-eye" x={x + 2.6} y={y - 4.6} width="5" height="9.2" rx="2.5" />
        </g>
      </g>
      <g className="dm-face-orbit">
        <circle cx="24" cy="4.6" r="3.2" fill={spark} className="dm-face-core" />
      </g>
    </>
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
  const phase = { "--dm-face-phase": facePhase(bot?.id ?? activeShape) } as CSSProperties;

  return (
    <span
      className={`dm-bot-glyph ${className}`}
      data-tone={activeTone}
      data-shape={activeShape}
      data-state={shown}
      style={phase}
      aria-hidden="true"
    >
      <svg viewBox="0 0 48 48" className="dm-bot-glyph-svg" aria-hidden="true" focusable="false">
        {renderFigure(FIGURES[activeShape])}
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
