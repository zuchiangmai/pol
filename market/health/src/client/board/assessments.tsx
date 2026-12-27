import { domain } from "@pol/locale/words";
import { Brain, Droplet, Microscope, Moon } from "lucide-react";
import { Bar } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { Bones } from "../loading/dots.tsx";
import { Duration } from "../value.tsx";
import { cvdTile, type TileModel } from "./cvd-card.tsx";
import { type CvdView, useCvd } from "./cvd-data.ts";
import { type SleepBoard, useSleepBoard } from "./sleep-card.tsx";
import { NEED } from "./sleep-latest.tsx";
import { scoreBand, useFittedWord } from "./sleep-score.tsx";

const t = domain("health");

const R = 26;
const C = 2 * Math.PI * R;

const TILE_WORD = { base: 18, fit: 36, min: 9 };

function Ring({ value, tone, word }: { value: number; tone: string; word: string }) {
  const fitted = useFittedWord(word, TILE_WORD);
  return (
    <svg className="h-tile-ring" viewBox="0 0 64 64" aria-hidden="true" data-tone={tone}>
      <circle className="h-tile-track" cx="32" cy="32" r={R} />
      <circle
        className="h-tile-arc"
        cx="32"
        cy="32"
        r={R}
        strokeDasharray={`${(Math.max(0, Math.min(100, value)) / 100) * C} ${C}`}
        transform="rotate(-90 32 32)"
      />
      <text ref={fitted.word} x="32" y="32">
        {word}
      </text>
      <text ref={fitted.probe} x="32" y="32" className="h-tile-probe" />
    </svg>
  );
}

function Waiting() {
  return (
    <span className="h-tile-wait">
      <Bones inline>
        <i data-ring="" />
        <Bar w="64px" h={10} />
      </Bones>
      <span className="visually-hidden">{t("Loading…")}</span>
    </span>
  );
}

export function sleepTile(board: SleepBoard | null | undefined, failed = false): TileModel {
  const base = { key: "sleep", name: t("Sleep"), to: "health/sleep", dot: false, dim: false };
  const s = board?.summary ?? null;
  const icon = (
    <span className="h-tile-ico" aria-hidden="true">
      <Moon />
    </span>
  );
  if (failed && !board) return { ...base, main: icon, sub: t("Can’t read the data."), cta: null };
  if (board === undefined) return { ...base, main: <Waiting />, sub: null, cta: null };
  if (s?.score) {
    const word = scoreBand(s.score.total);
    const tone = s.score.total >= 80 ? "ok" : s.score.total >= 60 ? "warn" : "bad";
    return {
      ...base,
      main: (
        <span className="h-tile-score" role="img" aria-label={t("Sleep score: {band}", { band: word })}>
          <Ring value={s.score.total} tone={tone} word={word} />
        </span>
      ),
      sub: <Duration ms={s.score.asleep * 60_000} />,
      cta: null,
    };
  }
  if (s && s.recent > 0 && s.recent < NEED)
    return {
      ...base,
      main: icon,
      sub: t("{n, plural, one {Needs # more night} other {Needs # more nights}}", { n: NEED - s.recent }),
      cta: null,
    };
  if (s?.duration) {
    const { asleep, bed } = s.duration;
    return {
      ...base,
      main: icon,
      sub: (
        <>
          {asleep === null ? t("Average in bed") : t("Average asleep")} <Duration ms={(asleep ?? bed) * 60_000} />
        </>
      ),
      cta: null,
    };
  }
  if (s?.recent) return { ...base, main: icon, sub: t("Not enough data to judge"), cta: null };
  return { ...base, to: "health/more", main: icon, sub: t("No recent nights"), cta: t("Connect a device") };
}

function heartTile(view: CvdView | null, failed: boolean): TileModel {
  if (view) return cvdTile(view);
  return {
    key: "cvd",
    name: t("Cardiovascular", { $ctx: "health tracking" }),
    to: "health/cvd",
    main: failed ? null : <Waiting />,
    sub: failed ? t("Can’t read the data.") : null,
    cta: null,
    dot: false,
    dim: false,
  };
}

export function Tiles({ tiles, go }: { tiles: TileModel[]; go: (path: string) => void }) {
  const later = [
    { key: "metabolic", name: t("Metabolic", { $ctx: "health tracking" }), icon: <Droplet /> },
    { key: "cognition", name: t("Cognition", { $ctx: "health tracking" }), icon: <Brain /> },
    { key: "cancer", name: t("Cancer", { $ctx: "health tracking" }), icon: <Microscope /> },
  ];
  return (
    <ul className="h-tiles" aria-label={t("Health Assessments")}>
      {tiles.map((x) => (
        <li key={x.key}>
          <button type="button" className="h-tile" data-dim={x.dim ? "" : undefined} onClick={() => go(x.to)}>
            {x.dot ? (
              <>
                <span className="h-tile-dot" aria-hidden="true" />
                <span className="visually-hidden">{t("New reminder")}</span>
              </>
            ) : null}
            <span className="h-tile-n">{x.name}</span>
            <span className="h-tile-m">{x.main}</span>
            <span className="h-tile-f">
              {x.sub ? <span className="h-tile-s">{x.sub}</span> : null}
              {x.cta ? <span className="h-tile-c">{x.cta}</span> : null}
            </span>
          </button>
        </li>
      ))}
      {later.map((x) => (
        <li key={x.key}>
          <div className="h-tile" data-soon="">
            <span className="h-tile-n">{x.name}</span>
            <span className="h-tile-m">
              <span className="h-tile-ico" aria-hidden="true">
                {x.icon}
              </span>
            </span>
            <span className="h-tile-f">
              <span className="h-tile-s">{t("Coming soon")}</span>
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Assessments({ deps, stamp, on, off = false }: { deps: Deps; stamp: number; on: boolean; off?: boolean }) {
  const sleep = useSleepBoard(deps, stamp, on);
  const cvd = useCvd(deps, stamp, on);
  return <Tiles tiles={[sleepTile(sleep.board, sleep.failed || off), heartTile(cvd.view, cvd.failed || off)]} go={deps.shell.go} />;
}
