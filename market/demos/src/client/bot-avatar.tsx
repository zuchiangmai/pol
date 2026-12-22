import type { ReactNode } from "react";
import { type DemosAgentTone, type DemosBot, type DemosBotShape, parseBotIconSpec } from "../model.ts";
import "./bot-avatar.css";

const rim = "rgb(246 243 236 / 24%)";

const bg = "var(--dm-face-ground, var(--dm-agent-bg))";
const fg = "var(--dm-face-ink, var(--dm-agent-fg))";
const spark = "var(--dm-face-spark)";

function renderFace(shape: DemosBotShape): ReactNode {
  switch (shape) {
    case "stylus":
      return (
        <>
          <rect x="4" y="4" width="40" height="40" rx="13" fill={bg} stroke={rim} strokeWidth="1.1" />
          <path
            d="M14.5 16H29.5M14.5 23.5H33M14.5 31H23.5"
            stroke={fg}
            strokeWidth="3.2"
            strokeLinecap="round"
            fill="none"
            className="dm-face-glyph"
          />
          <circle cx="31.8" cy="31" r="3.5" fill={spark} className="dm-face-core" />
        </>
      );
    case "astrolabe":
      return (
        <>
          <path
            d="M24 2.6L39.1 8.9L45.4 24L39.1 39.1L24 45.4L8.9 39.1L2.6 24L8.9 8.9Z"
            fill={bg}
            stroke={rim}
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <circle
            cx="24"
            cy="24"
            r="12.6"
            fill="none"
            stroke={fg}
            strokeOpacity="0.3"
            strokeWidth="1.8"
            strokeDasharray="13 5.8"
            strokeLinecap="round"
            className="dm-face-orbit"
          />
          <path d="M24 10.6L27.3 20.7L37.4 24L27.3 27.3L24 37.4L20.7 27.3L10.6 24L20.7 20.7Z" fill={fg} className="dm-face-glyph" />
          <circle cx="24" cy="24" r="3.3" fill={spark} className="dm-face-core" />
        </>
      );
    case "lampas":
      return (
        <>
          <path
            d="M24 3C35.8 3 44 11.8 44 25C44 37 35.8 45 24 45C12.2 45 4 37 4 25C4 11.8 12.2 3 24 3Z"
            fill={bg}
            stroke={rim}
            strokeWidth="1.1"
          />
          <path
            d="M24 10.8C29.6 17.4 32 22 30 27.6C28.6 31.3 26.4 33.2 24 33.2C21.6 33.2 19.4 31.3 18 27.6C16 22 18.4 17.4 24 10.8Z"
            fill={fg}
            className="dm-face-glyph"
          />
          <circle cx="24" cy="26.2" r="3.4" fill={spark} className="dm-face-core" />
        </>
      );
    case "olive":
      return (
        <>
          <path
            d="M24 3.2C37.2 3.2 44.8 10.8 44.8 24C44.8 37.2 37.2 44.8 24 44.8C10.8 44.8 3.2 37.2 3.2 24C3.2 10.8 10.8 3.2 24 3.2Z"
            fill={bg}
            stroke={rim}
            strokeWidth="1.1"
          />
          <path d="M15.6 31.4C15.6 19.8 22.8 13.8 33.2 13.8C33.2 24.2 26.8 31.4 15.6 31.4Z" fill={fg} className="dm-face-glyph" />
          <path d="M16.4 30.6L26.8 20.2" stroke={bg} strokeWidth="2" strokeLinecap="round" />
          <circle cx="16.5" cy="32.2" r="3" fill={spark} className="dm-face-core" />
        </>
      );
    case "clepsydra":
      return (
        <>
          <rect x="5.2" y="5.2" width="37.6" height="37.6" rx="11" transform="rotate(8 24 24)" fill={bg} stroke={rim} strokeWidth="1.1" />
          <path d="M16.4 14.4H31.6L25.2 24L31.6 33.6H16.4L22.8 24Z" fill={fg} className="dm-face-glyph" />
          <circle cx="24" cy="24" r="3.1" fill={spark} className="dm-face-core" />
        </>
      );
    case "symbolon":
      return (
        <>
          <path d="M15.5 4H32.5L44 15.5V32.5L32.5 44H15.5L4 32.5V15.5Z" fill={bg} stroke={rim} strokeWidth="1.1" strokeLinejoin="round" />
          <circle cx="19.5" cy="24" r="6.6" fill={fg} className="dm-face-glyph" />
          <circle cx="28.5" cy="24" r="6.6" fill={spark} fillOpacity="0.9" className="dm-face-core" />
        </>
      );
    case "salpinx":
      return (
        <>
          <circle cx="24" cy="24" r="20.8" fill={bg} stroke={rim} strokeWidth="1.1" />
          <path d="M14.4 26.2V21.8L27.8 14.8V33.2L14.4 26.2Z" fill={fg} className="dm-face-glyph" />
          <path
            d="M32.8 18.2C35.8 21.4 35.8 26.6 32.8 29.8"
            stroke={spark}
            strokeWidth="3.2"
            strokeLinecap="round"
            fill="none"
            className="dm-face-core"
          />
        </>
      );
    case "seal":
      return (
        <>
          <path
            d="M40.45 17.19A7.4 7.4 0 0 1 40.45 30.81A7.4 7.4 0 0 1 30.81 40.45A7.4 7.4 0 0 1 17.19 40.45A7.4 7.4 0 0 1 7.55 30.81A7.4 7.4 0 0 1 7.55 17.19A7.4 7.4 0 0 1 17.19 7.55A7.4 7.4 0 0 1 30.81 7.55A7.4 7.4 0 0 1 40.45 17.19Z"
            fill={bg}
            stroke={rim}
            strokeWidth="1.1"
          />
          <circle
            cx="24"
            cy="24"
            r="11.2"
            fill="none"
            stroke={fg}
            strokeWidth="2.4"
            strokeDasharray="56 14.4"
            strokeLinecap="round"
            className="dm-face-orbit"
          />
          <path
            d="M24 17.8A3.5 3.5 0 0 1 25.9 24.3L27.3 30.6H20.7L22.1 24.3A3.5 3.5 0 0 1 24 17.8Z"
            fill={spark}
            className="dm-face-core"
          />
        </>
      );
    case "scrolls":
      return (
        <>
          <rect
            x="6.2"
            y="6.2"
            width="35.6"
            height="35.6"
            rx="10.5"
            transform="rotate(45 24 24)"
            fill={bg}
            stroke={rim}
            strokeWidth="1.1"
          />
          <path
            d="M24 11.2C26.7 16.3 26.7 19.4 24 22C21.3 19.4 21.3 16.3 24 11.2ZM36.8 24C31.7 26.7 28.6 26.7 26 24C28.6 21.3 31.7 21.3 36.8 24ZM24 36.8C21.3 31.7 21.3 28.6 24 26C26.7 28.6 26.7 31.7 24 36.8ZM11.2 24C16.3 21.3 19.4 21.3 22 24C19.4 26.7 16.3 26.7 11.2 24Z"
            fill={fg}
            className="dm-face-orbit"
          />
          <circle cx="24" cy="24" r="3.4" fill={spark} className="dm-face-core" />
        </>
      );
    case "stele":
      return (
        <>
          <rect x="4" y="4" width="40" height="40" rx="12.5" fill={bg} stroke={rim} strokeWidth="1.1" />
          <path
            d="M10.5 34.5L19.2 23.4C20 22.4 21.5 22.4 22.3 23.4L25.6 27.4L30.2 18.8C31 17.3 33 17.3 33.8 18.8L39.5 34.5H10.5Z"
            fill={fg}
            className="dm-face-glyph"
          />
          <path d="M32 10.6L34.5 16.2H29.5L32 10.6Z" fill={spark} className="dm-face-core" />
        </>
      );
    case "amphora":
      return (
        <>
          <path
            d="M14.5 7.2C18.8 5 29.2 5 33.5 7.2L39.5 21.5C40.6 27.8 36.6 39 31.4 42.2C27.2 44.4 20.8 44.4 16.6 42.2C11.4 39 7.4 27.8 8.5 21.5Z"
            fill={bg}
            stroke={rim}
            strokeWidth="1.1"
          />
          <path d="M14 39.4Q24 43 34 39.4" stroke={fg} strokeOpacity="0.64" strokeWidth="2.2" strokeLinecap="round" fill="none" />
          <circle cx="24" cy="23.5" r="9.8" fill={spark} fillOpacity="0.25" className="dm-face-orbit" />
          <circle cx="24" cy="23.5" r="5.2" fill={spark} className="dm-face-core" />
        </>
      );
    default:
      return (
        <>
          <circle cx="24" cy="24" r="21" fill={bg} stroke={rim} strokeWidth="1.1" />
          <circle
            cx="24"
            cy="24"
            r="13.5"
            fill="none"
            stroke={fg}
            strokeOpacity="0.36"
            strokeWidth="2.4"
            strokeDasharray="68 16.8"
            strokeLinecap="round"
            className="dm-face-orbit"
          />
          <circle cx="24" cy="24" r="8" fill="none" stroke={fg} strokeWidth="2.6" className="dm-face-glyph" />
          <circle cx="26.5" cy="21.5" r="3.8" fill={spark} className="dm-face-core" />
        </>
      );
  }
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
  readonly state?: "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";
  readonly className?: string;
}): ReactNode {
  const resolved = bot ? parseBotIconSpec(bot) : { shape: shape ?? "seal", tone: tone ?? "aegean" };
  const activeShape = shape ?? resolved.shape;
  const activeTone = tone ?? resolved.tone;

  return (
    <span className={`dm-bot-glyph ${className}`} data-tone={activeTone} data-shape={activeShape} data-state={state} aria-hidden="true">
      <svg viewBox="0 0 48 48" className="dm-bot-glyph-svg" aria-hidden="true" focusable="false">
        {renderFace(activeShape)}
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
