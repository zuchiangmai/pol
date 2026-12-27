import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronRight, History } from "lucide-react";
import { type ReactNode, useId } from "react";
import type { AirLevel } from "../lib/health/score/room/bands.ts";
import { num, unitOf } from "./room-chart.tsx";
import { airName } from "./room-words.ts";

const t = domain("health");

export const RoomArt = () => (
  <svg className="h-scene-art" viewBox="0 0 132 104" aria-hidden="true" focusable="false">
    <rect x="44" y="10" width="62" height="50" rx="8" fill="#0f1935" stroke="#5a6a9c" strokeWidth="2.5" />
    <path d="M46 50c10-9 18-10 27-4 8-8 20-9 31-1v7a6 6 0 0 1-6 6H52a6 6 0 0 1-6-6z" fill="#2c3d6e" />
    <path d="M92 20a10 10 0 1 0 6 17 11 11 0 0 1-6-17z" fill="#ffe3a8" />
    <g fill="#dfe6fb">
      <circle cx="56" cy="21" r="1.3" />
      <circle cx="66" cy="31" r="1" />
      <circle cx="74" cy="18" r="1.1" />
    </g>
    <path d="M75 11v48" stroke="#5a6a9c" strokeWidth="2" />
    <rect x="12" y="50" width="10" height="46" rx="4" fill="#7485b8" />
    <rect x="16" y="76" width="108" height="14" rx="5" fill="#5a6a9c" />
    <rect x="24" y="63" width="28" height="15" rx="6.5" fill="#eef1fb" />
    <path d="M48 78c1-9 7-13 16-13h44c10 0 16 5 16 13v4H48z" fill="#a9b8e6" />
    <path d="M48 78c1-9 7-13 16-13h7c-8 1-12 6-12 17H48z" fill="#d3dcf6" />
    <rect x="116" y="86" width="8" height="10" rx="2.5" fill="#7485b8" />
  </svg>
);

export function RoomScene({ label, name, sub }: { label: string; name: string; sub?: string | undefined }) {
  return (
    <div className="h-scene">
      <p className="h-scene-t">
        <small>{label}</small> <b>{name}</b> {sub ? <span>{sub}</span> : null}
      </p>
      <RoomArt />
    </div>
  );
}

export function HeroFrame({ name, open, children }: { name: string; open: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <section className="h-sky h-hero h-sl-tap" aria-labelledby={id}>
      <header>
        <div>
          <h2 id={id}>
            <button type="button" className="h-sl-open" onClick={open}>
              {t("Sleep Room")}
              <ChevronRight aria-hidden="true" />
            </button>
          </h2>
          <span>{name}</span>
        </div>
        <RoomArt />
      </header>
      {children}
    </section>
  );
}

const BY_SYMBOL = new Set(["x:room_co2", "x:room_pm25"]);

export function AirValues({
  values,
  levels = {},
}: {
  values: readonly { code: string; value: number }[];
  levels?: Readonly<Record<string, AirLevel>>;
}) {
  return (
    <ul>
      {values.map(({ code, value }) => (
        <li key={code} data-code={code} data-off={levels[code] && levels[code] !== "ok" ? "" : undefined}>
          <small>{airName(code)}</small>{" "}
          <b>
            {num(value)}
            {unitOf(code) ? (
              <small className={BY_SYMBOL.has(code) ? "visually-hidden" : undefined}>
                {unitOf(code) === "%" ? "%" : ` ${unitOf(code)}`}
              </small>
            ) : null}
          </b>
        </li>
      ))}
    </ul>
  );
}

export const HistoryButton = ({ open }: { open: () => void }) => (
  <Button aria-label={t("Stay History")} onClick={open}>
    <History /> <span className="h-top-lbl">{t("Stay History")}</span>
  </Button>
);
