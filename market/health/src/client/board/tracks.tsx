import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Brain, ChevronLeft, ChevronRight, Droplet, Microscope, Moon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { Duration } from "../home.tsx";
import { cvdTile, type TileModel } from "./cvd-card.tsx";
import { type CvdView, useCvd } from "./cvd-data.ts";
import { CvdBoardCard, hasBoardCard } from "./cvd-page.tsx";
import { NEED, type SleepBoard, SleepCardView, useSleepBoard } from "./sleep-card.tsx";
import { scoreBand, useFittedWord } from "./sleep-score.tsx";
import { localToday } from "./sleep-today.ts";

const t = domain("health");

const ORDER_KEY = "board.order";
const KEYS = ["sleep", "cvd"] as const;
type Key = (typeof KEYS)[number];
const isKey = (k: string): k is Key => (KEYS as readonly string[]).includes(k);

export function orderOf(saved: unknown): Key[] {
  const listed = typeof saved === "string" ? saved.split(",").filter(isKey) : [];
  const seen = [...new Set(listed)];
  return [...seen, ...KEYS.filter((k) => !seen.includes(k))];
}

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
      <span aria-hidden="true" />
      <span aria-hidden="true" />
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
    const latest = s.trend?.at(-1) ?? null;
    const mins = latest ? (latest.asleep ?? latest.bed) : null;
    return {
      ...base,
      main: (
        <span className="h-tile-score" role="img" aria-label={t("Sleep score: {band}", { band: word })}>
          <Ring value={s.score.total} tone={tone} word={word} />
        </span>
      ),
      sub: mins !== null ? <Duration ms={mins * 60_000} /> : null,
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
  return { ...base, main: icon, sub: t("No recent nights"), cta: t("Connect a device") };
}

function soon(key: string, name: string, icon: ReactNode) {
  return { key, name, icon };
}

export function Tracks({ tiles, go, move }: { tiles: TileModel[]; go: (path: string) => void; move: (key: string, by: -1 | 1) => void }) {
  const [editing, setEditing] = useState(false);
  const [said, setSaid] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    list.current?.querySelector<HTMLButtonElement>(`[data-move="${focus}"]`)?.focus();
    setFocus(null);
  }, [focus]);
  const shift = (x: TileModel, i: number, by: -1 | 1) => {
    const to = i + by;
    if (to < 0 || to >= tiles.length) return;
    move(x.key, by);
    setFocus(`${x.key}${by}`);
    setSaid(t("{name} moved to position {n, number} of {total, number}", { name: x.name, n: to + 1, total: tiles.length }));
  };
  const later = [
    soon("metabolic", t("Metabolic", { $ctx: "health tracking" }), <Droplet />),
    soon("cognition", t("Cognition", { $ctx: "health tracking" }), <Brain />),
    soon("cancer", t("Cancer", { $ctx: "health tracking" }), <Microscope />),
  ];
  return (
    <section className="h-tracks" aria-labelledby="h-tracks-h">
      <header className="h-tracks-h">
        <h2 id="h-tracks-h">{t("Health tracking")}</h2>
        <Button variant="ghost" onClick={() => setEditing(!editing)}>
          {editing ? t("Done") : t("Edit")}
        </Button>
      </header>
      {editing ? <p className="h-tracks-hint">{t("Use the arrows to change the order. Coming soon tiles stay at the end.")}</p> : null}
      <ul className="h-tiles" ref={list} data-editing={editing ? "" : undefined}>
        {tiles.map((x, i) => (
          <li key={x.key} className="h-tile-li">
            <button type="button" className="h-tile" data-dim={x.dim ? "" : undefined} disabled={editing} onClick={() => go(x.to)}>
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
                {x.cta && !editing ? <span className="h-tile-c">{x.cta}</span> : null}
              </span>
            </button>
            {editing ? (
              <span className="h-tile-move">
                <Button
                  aria-label={t("Move {name} earlier", { name: x.name })}
                  aria-disabled={i === 0}
                  data-move={`${x.key}-1`}
                  onClick={() => shift(x, i, -1)}
                >
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Button
                  aria-label={t("Move {name} later", { name: x.name })}
                  aria-disabled={i === tiles.length - 1}
                  data-move={`${x.key}1`}
                  onClick={() => shift(x, i, 1)}
                >
                  <ChevronRight aria-hidden="true" />
                </Button>
              </span>
            ) : null}
          </li>
        ))}
        {later.map((x) => (
          <li key={x.key} className="h-tile-li">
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
      <p className="visually-hidden" role="status">
        {said}
      </p>
    </section>
  );
}

interface BoardParts {
  tracks?: ReactNode;
  cards?: { key: Key; node: ReactNode; full?: boolean }[];
}

export function boardTiles(
  order: readonly Key[],
  sleep: { board: SleepBoard | null | undefined; failed: boolean },
  cvd: { view: CvdView | null; failed: boolean },
): TileModel[] {
  return order.map((k) => {
    if (k === "sleep") return sleepTile(sleep.board, sleep.failed);
    if (cvd.view) return cvdTile(cvd.view);
    return {
      key: "cvd",
      name: t("Cardiovascular", { $ctx: "health tracking" }),
      to: "health/cvd",
      main: cvd.failed ? null : <Waiting />,
      sub: cvd.failed ? t("Can’t read the data.") : null,
      cta: null,
      dot: false,
      dim: false,
    };
  });
}

export function Board({
  deps,
  go,
  stamp,
  on,
  children,
}: {
  deps: Pick<Deps, "db" | "profile">;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  children: (parts: BoardParts) => ReactNode;
}) {
  const sleep = useSleepBoard(deps, stamp, on);
  const cvd = useCvd(deps, stamp, on);
  const view = cvd.view;
  const [order, setOrder] = useState<Key[]>(() => orderOf(null));
  const moved = useRef(false);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void stamp;
    void deps.db.rpc.getSettings({ keys: [ORDER_KEY] }).then(
      (s) => live && !moved.current && setOrder(orderOf(s[ORDER_KEY])),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [deps, stamp, on]);
  if (!on) return children({});
  const move = (key: string, by: -1 | 1) => {
    const i = isKey(key) ? order.indexOf(key) : -1;
    const j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j] as Key, next[i] as Key];
    setOrder(next);
    moved.current = true;
    void deps.db.rpc.setSettings({ values: { [ORDER_KEY]: next.join(",") } }).catch(() => undefined);
  };
  const today = localToday(sleep.now);
  const big: Record<Key, ReactNode> = {
    sleep: <SleepCardView board={sleep.board ?? null} today={today} go={go} />,
    cvd: view && hasBoardCard(view) ? <CvdBoardCard view={view} go={go} /> : null,
  };
  return children({
    tracks: <Tracks tiles={boardTiles(order, sleep, cvd)} go={go} move={move} />,
    cards: order.map((key) => ({ key, node: big[key], full: key === "sleep" && !!sleep.board?.sources.length })),
  });
}
