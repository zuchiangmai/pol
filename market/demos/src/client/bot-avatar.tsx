import type { ReactNode } from "react";
import { type DemosAgentTone, type DemosBot, type DemosBotShape, parseBotIconSpec } from "../model.ts";

function renderCivicEmblem(shape: DemosBotShape): ReactNode {
  switch (shape) {
    case "tholos":
      return (
        <g className="dm-seal-mark">
          <path d="M24 12.2L35.4 19.2H12.6Z" />
          <rect x="13.5" y="19.8" width="21" height="2.1" rx="0.8" opacity="0.72" />
          <rect x="15.4" y="22.8" width="3.1" height="10.4" rx="1" />
          <rect x="22.45" y="22.8" width="3.1" height="10.4" rx="1" />
          <rect x="29.5" y="22.8" width="3.1" height="10.4" rx="1" />
          <rect x="12.6" y="33.8" width="22.8" height="2.5" rx="1.1" />
        </g>
      );
    case "stylus":
      return (
        <g className="dm-seal-mark">
          <rect x="13.5" y="14.5" width="16.5" height="19.5" rx="2.4" opacity="0.28" />
          <path
            d="M15.2 14.5H28.2C29.4 14.5 30.3 15.4 30.3 16.6V31.8C30.3 33 29.4 34 28.2 34H15.2C14 34 13.1 33 13.1 31.8V16.6C13.1 15.4 14 14.5 15.2 14.5Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
          />
          <rect x="16.6" y="19.2" width="9.2" height="2" rx="1" />
          <rect x="16.6" y="23.4" width="7.4" height="2" rx="1" />
          <rect x="16.6" y="27.6" width="5.4" height="2" rx="1" opacity="0.72" />
          <path d="M26.4 33.4L35.6 15.2" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" />
          <circle cx="35.6" cy="15.2" r="1.6" />
        </g>
      );
    case "seal":
      return (
        <g className="dm-seal-mark">
          <circle cx="24" cy="24" r="10.6" fill="none" stroke="currentColor" strokeWidth="2.2" />
          <circle cx="24" cy="24" r="6.8" opacity="0.24" />
          <path d="M24 18.8A3.3 3.3 0 0 1 25.7 24.9L26.9 30H21.1L22.3 24.9A3.3 3.3 0 0 1 24 18.8Z" />
        </g>
      );
    case "symbolon":
      return (
        <g className="dm-seal-mark">
          <path d="M22.2 13.2A10.8 10.8 0 0 0 22.2 34.8L20.4 31L23 28.2L20.2 25.2L23 22.2L20.4 19.2L22.6 16.4Z" />
          <path d="M25.8 13.2A10.8 10.8 0 0 1 25.8 34.8L24.2 31L26.8 28.2L24 25.2L26.8 22.2L24.2 19.2L26.4 16.4Z" opacity="0.68" />
        </g>
      );
    case "clepsydra":
      return (
        <g className="dm-seal-mark">
          <rect x="15" y="13.2" width="18" height="2.4" rx="1.2" />
          <rect x="15" y="32.4" width="18" height="2.4" rx="1.2" />
          <path
            d="M17.2 15.6H30.8L25.6 23.2C24.8 24.3 24.8 23.7 25.6 24.8L30.8 32.4H17.2L22.4 24.8C23.2 23.7 23.2 24.3 22.4 23.2Z"
            opacity="0.3"
          />
          <path
            d="M17.4 15.6L22.8 23.4C23.4 24.2 23.4 23.8 22.8 24.6L17.4 32.4M30.6 15.6L25.2 23.4C24.6 24.2 24.6 23.8 25.2 24.6L30.6 32.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <circle cx="24" cy="24" r="1.6" />
          <path d="M19.6 30.6H28.4L24 26.8Z" />
        </g>
      );
    case "salpinx":
      return (
        <g className="dm-seal-mark">
          <rect x="12.5" y="22.4" width="13.5" height="3.2" rx="1.6" />
          <circle cx="13.4" cy="24" r="2.3" />
          <path d="M24.8 22.4C28.2 21.3 30.8 18.4 32.6 15.8V32.2C30.8 29.6 28.2 26.7 24.8 25.6Z" />
          <path d="M35.4 19.8Q38.2 24 35.4 28.2" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" opacity="0.72" />
        </g>
      );
    case "lampas":
      return (
        <g className="dm-seal-mark">
          <path d="M24 11.8C28.4 16.4 30.2 20.2 28.6 23.8C27.5 26.3 25.8 27.6 24 27.6C22.2 27.6 20.4 26.2 19.5 23.8C18.6 21.4 20 19.4 21.2 18.2C21.2 20.2 22.1 21.2 23.1 21.2C22.1 18.1 23 15.1 24 11.8Z" />
          <rect x="17.8" y="28.6" width="12.4" height="2.6" rx="1.3" />
          <path d="M19.8 31.2L16.4 35.6M28.2 31.2L31.6 35.6" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
        </g>
      );
    case "stele":
      return (
        <g className="dm-seal-mark">
          <path
            d="M16.2 34.2V20.6C16.2 16 19.7 13 24 13C28.3 13 31.8 16 31.8 20.6V34.2Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
          />
          <rect x="19.6" y="19.2" width="8.8" height="2" rx="1" />
          <rect x="19.6" y="23.2" width="6.8" height="2" rx="1" opacity="0.75" />
          <circle cx="24" cy="29.2" r="2.4" />
          <rect x="13.8" y="33.6" width="20.4" height="2.4" rx="1.2" />
        </g>
      );
    case "scrolls":
      return (
        <g className="dm-seal-mark">
          <rect x="14.2" y="14.2" width="19.6" height="19.6" rx="2.6" fill="none" stroke="currentColor" strokeWidth="2.1" />
          <path d="M14.2 24H33.8M24 14.2V33.8" stroke="currentColor" strokeWidth="1.8" opacity="0.55" />
          <circle cx="19.1" cy="19.1" r="2.2" />
          <circle cx="28.9" cy="19.1" r="2.2" />
          <circle cx="19.1" cy="28.9" r="2.2" />
          <circle cx="28.9" cy="28.9" r="2.2" opacity="0.65" />
        </g>
      );
    case "olive":
      return (
        <g className="dm-seal-mark">
          <path
            d="M20.5 33.4C15.8 30.4 13.8 24.4 15.6 18.4M27.5 33.4C32.2 30.4 34.2 24.4 32.4 18.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <ellipse cx="15.2" cy="25.2" rx="3.2" ry="1.8" transform="rotate(-36 15.2 25.2)" />
          <ellipse cx="16.8" cy="19.2" rx="3.2" ry="1.8" transform="rotate(-24 16.8 19.2)" />
          <ellipse cx="32.8" cy="25.2" rx="3.2" ry="1.8" transform="rotate(36 32.8 25.2)" />
          <ellipse cx="31.2" cy="19.2" rx="3.2" ry="1.8" transform="rotate(24 31.2 19.2)" />
          <circle cx="24" cy="15.6" r="2.3" />
        </g>
      );
    case "amphora":
      return (
        <g className="dm-seal-mark">
          <rect x="20.2" y="13" width="7.6" height="2.4" rx="1.2" />
          <path d="M21.2 15.4H26.8V18C30.4 19.4 32.4 22.5 32.4 26.4C32.4 30.8 29.2 34.2 25.8 35.4H22.2C18.8 34.2 15.6 30.8 15.6 26.4C15.6 22.5 17.6 19.4 21.2 18Z" />
          <path
            d="M20.6 18.2C17.2 17.6 15.4 19.6 16.6 22.4M27.4 18.2C30.8 17.6 32.6 19.6 31.4 22.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
      );
    case "astrolabe":
      return (
        <g className="dm-seal-mark">
          <circle cx="24" cy="24" r="10.5" fill="none" stroke="currentColor" strokeWidth="2.1" />
          <ellipse cx="24" cy="24" rx="10.5" ry="4.4" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.65" />
          <path d="M24 13.5V34.5" stroke="currentColor" strokeWidth="1.6" opacity="0.65" />
          <path d="M24 17.2L26.6 24L24 30.8L21.4 24Z" />
        </g>
      );
  }
}

export function BotAvatar({
  bot,
  shape,
  tone,
  className = "dm-bot-svg",
}: {
  readonly bot?: Pick<DemosBot, "id" | "role" | "icon">;
  readonly shape?: DemosBotShape;
  readonly tone?: DemosAgentTone;
  readonly className?: string;
}): ReactNode {
  const resolved = bot ? parseBotIconSpec(bot) : { shape: shape ?? "seal", tone: tone ?? "aegean" };
  const activeShape = shape ?? resolved.shape;
  const activeTone = tone ?? resolved.tone;

  return (
    <span className={`dm-bot-glyph ${className}`} data-tone={activeTone} data-shape={activeShape} aria-hidden="true">
      <svg viewBox="0 0 48 48" className="dm-bot-glyph-svg" aria-hidden="true" focusable="false">
        <rect x="3.5" y="3.5" width="41" height="41" rx="13.5" className="dm-seal-ground" />
        <rect x="6.8" y="6.8" width="34.4" height="34.4" rx="10.4" className="dm-seal-rim" />
        {renderCivicEmblem(activeShape)}
      </svg>
    </span>
  );
}
