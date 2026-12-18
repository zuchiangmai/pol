import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ChangeEvent, type DragEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { DicomError } from "../lib/health/dicom/parse.ts";
import type { Frame } from "../lib/health/dicom/pixels.ts";
import type { Series } from "../lib/health/dicom/series.ts";
import { edgesOf, paint, type Window, windowOf } from "../lib/health/dicom/show.ts";
import { TopBar } from "../parts.tsx";
import { createLoader, type Loader, type Opened, openScans, type Source } from "./scan-files.ts";
import { wheelSteps } from "./wheel.ts";

const t = domain("health");

type Preset = { key: string; label: string; win: Window | null };

const presetsFor = (modality: string): Preset[] =>
  modality === "CT"
    ? [
        { key: "saved", label: t("As saved"), win: null },
        { key: "soft", label: t("Soft tissue"), win: { center: 40, width: 400 } },
        { key: "lung", label: t("Lung", { $ctx: "scan view" }), win: { center: -600, width: 1500 } },
        { key: "bone", label: t("Bone", { $ctx: "scan view" }), win: { center: 500, width: 2000 } },
        { key: "brain", label: t("Brain", { $ctx: "scan view" }), win: { center: 40, width: 80 } },
      ]
    : [];

const ZOOMS = [1, 2, 3] as const;

const modalityName = (m: string): string => (m === "MR" ? "MRI" : m);

const dayOf = (s: string): string => {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  return m ? fmt.date(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime(), "long") : "";
};

const nameOf = (s: Series<Source>): string => s.title || s.part || t("Series {n}", { n: s.no });

const same = (a: Window, b: Window) => a.center === b.center && a.width === b.width;

function Viewer({ series, load }: { series: Series<Source>; load: Loader }): ReactNode {
  const count = series.slices.length;
  const [at, setAt] = useState(Math.floor(count / 2));
  const [win, setWin] = useState<Window | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [shown, setShown] = useState<{ at: number; frame: Frame } | null>(null);
  const [failed, setFailed] = useState<"syntax" | "broken" | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const slice = series.slices[at];
  const drawn = shown ? series.slices[shown.at] : undefined;
  const base = useMemo(() => (shown && drawn ? windowOf(shown.frame, drawn.plane) : null), [shown, drawn]);
  const now = win ?? base;

  useEffect(() => {
    if (!slice) return;
    let live = true;
    load(slice).then(
      (frame) => {
        if (!live) return;
        setFailed(null);
        setShown({ at, frame });
      },
      (e: unknown) => {
        if (!live) return;
        setShown(null);
        setFailed(e instanceof DicomError && e.code === "syntax" ? "syntax" : "broken");
      },
    );
    return () => {
      live = false;
    };
  }, [slice, at, load]);

  useEffect(() => {
    const g = canvas.current?.getContext("2d");
    if (!g || !shown || !drawn || !now) return;
    g.putImageData(
      new ImageData(paint(shown.frame, drawn.plane, now, drawn.info.format.photometric), shown.frame.cols, shown.frame.rows),
      0,
      0,
    );
  }, [shown, drawn, now]);

  useEffect(() => {
    const el = stage.current;
    if (!el || zoom > 1) return;
    return wheelSteps(el, (steps) => setAt((n) => Math.min(count - 1, Math.max(0, n + steps))));
  }, [count, zoom]);

  if (!slice) return null;
  const { rows, cols } = slice.info.format;
  const [down, across] = slice.plane.spacing ?? [1, 1];
  const ratio = (cols * across) / (rows * down);
  const edges = edgesOf(slice.plane.orientation);
  const presets = presetsFor(series.modality);
  const ct = series.modality === "CT";
  const reach = base ?? { center: 0, width: 1 };
  const range = ct
    ? { from: -1200, to: 2000, wide: 4000 }
    : { from: Math.floor(reach.center - reach.width), to: Math.ceil(reach.center + reach.width), wide: Math.ceil(reach.width * 3) };
  const gray = !shown?.frame.color;

  return (
    <section className="h-card h-scan" aria-label={nameOf(series)}>
      <div className="h-scan-box">
        <div className="h-scan-stage" ref={stage}>
          <canvas
            ref={canvas}
            width={cols}
            height={rows}
            role="img"
            aria-label={t("Image {n, number} of {total, number}", { n: at + 1, total: count })}
            style={{ inlineSize: `calc(min(100%, 64dvh * ${ratio}) * ${zoom})`, aspectRatio: String(ratio) }}
            hidden={!!failed}
          />
          {failed ? (
            <p className="h-scan-bad" role="status">
              {failed === "syntax"
                ? t("This image uses a compression that can’t be shown here yet.")
                : t("This image is damaged and can’t be shown.")}
            </p>
          ) : null}
        </div>
        {edges && !failed ? (
          <div className="h-scan-edges" aria-hidden="true">
            <span data-e="t">{edges.top}</span>
            <span data-e="l">{edges.left}</span>
            <span data-e="r">{edges.right}</span>
            <span data-e="b">{edges.bottom}</span>
          </div>
        ) : null}
      </div>
      {count > 1 ? (
        <label className="h-scan-range">
          <span>{t("Image {n, number} of {total, number}", { n: at + 1, total: count })}</span>
          <input type="range" min={0} max={count - 1} value={at} onChange={(e) => setAt(Number(e.target.value))} />
        </label>
      ) : null}
      {gray && presets.length ? (
        <fieldset className="h-segctl h-scan-presets">
          <legend className="visually-hidden">{t("Show best")}</legend>
          {presets.map((p) => (
            <button key={p.key} type="button" aria-pressed={p.win ? !!win && same(win, p.win) : !win} onClick={() => setWin(p.win)}>
              {p.label}
            </button>
          ))}
        </fieldset>
      ) : null}
      {gray && now ? (
        <div className="h-scan-tune">
          <label className="h-scan-range">
            <span>{t("Brightness")}</span>
            <input
              type="range"
              min={-range.to}
              max={-range.from}
              step="any"
              value={-now.center}
              onChange={(e) => setWin({ center: -Number(e.target.value), width: now.width })}
            />
          </label>
          <label className="h-scan-range">
            <span>{t("Contrast")}</span>
            <input
              type="range"
              min={-range.wide}
              max={-1}
              step="any"
              value={-now.width}
              onChange={(e) => setWin({ center: now.center, width: Math.max(1, -Number(e.target.value)) })}
            />
          </label>
        </div>
      ) : null}
      <div className="h-scan-foot">
        <fieldset className="h-segctl">
          <legend className="visually-hidden">{t("Zoom")}</legend>
          {ZOOMS.map((z) => (
            <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {`${z}×`}
            </button>
          ))}
        </fieldset>
        {win && !ct ? (
          <Button variant="ghost" onClick={() => setWin(null)}>
            {t("Reset brightness and contrast")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

type State = { s: "idle" } | { s: "reading"; done: number; total: number } | { s: "open"; got: Opened };

export function ScansPage({
  deps,
  back,
  open = openScans,
  load: given,
}: {
  deps: Pick<Deps, "shell">;
  back: () => void;
  open?: typeof openScans;
  load?: Loader;
}): ReactNode {
  const [state, setState] = useState<State>({ s: "idle" });
  const [key, setKey] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const run = useRef<AbortController | null>(null);
  const load = useMemo(() => given ?? createLoader(), [given]);
  const folders = useMemo(() => "webkitdirectory" in document.createElement("input"), []);
  useEffect(() => () => run.current?.abort(), []);

  const read = async (list: readonly File[]) => {
    if (!list.length) return;
    run.current?.abort();
    const ctl = new AbortController();
    run.current = ctl;
    setState({ s: "reading", done: 0, total: list.length });
    const got = await open(list, {
      signal: ctl.signal,
      onRead: (done, total) => {
        if (!ctl.signal.aborted) setState({ s: "reading", done, total });
      },
    }).catch((): Opened => ({ series: [], skipped: list.length, unsupported: 0 }));
    if (ctl.signal.aborted) return;
    setKey(got.series[0]?.key ?? null);
    setState({ s: "open", got });
  };
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const list = [...(e.target.files ?? [])];
    e.target.value = "";
    void read(list);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void read([...e.dataTransfer.files]);
  };

  const got = state.s === "open" ? state.got : null;
  const series = got?.series.find((s) => s.key === key);
  const day = series ? dayOf(series.date) : "";
  const busy = state.s === "reading";

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dropping files is an extra way in; the buttons do the same
    <div
      className="h-page h-scans"
      data-over={over ? "" : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(false);
      }}
      onDrop={drop}
    >
      <TopBar title={t("CT and MRI Scans")} back="page" onBack={back} />
      <input ref={files} type="file" multiple hidden onChange={chosen} aria-label={t("Choose scan files")} />
      {folders ? (
        <input
          ref={folder}
          type="file"
          multiple
          hidden
          onChange={chosen}
          aria-label={t("Choose a scan folder")}
          {...{ webkitdirectory: "" }}
        />
      ) : null}

      {series ? (
        <>
          <p className="h-scan-what">
            <b>{[modalityName(series.modality), nameOf(series)].filter(Boolean).join(" · ")}</b>
            {day ? <small>{day}</small> : null}
          </p>
          <Viewer key={series.key} series={series} load={load} />
          {(got?.series.length ?? 0) > 1 ? (
            <>
              <h2 className="h-sect" id="h-scan-list">
                {t("Series in these files")}
              </h2>
              <ul className="h-rows" aria-labelledby="h-scan-list">
                {got?.series.map((s) => (
                  <li key={s.key}>
                    <button type="button" className="h-rowbtn" aria-pressed={s.key === key} onClick={() => setKey(s.key)}>
                      <span className="h-rowbtn-l">{[modalityName(s.modality), nameOf(s)].filter(Boolean).join(" · ")}</span>
                      <span className="h-rowbtn-v">{t("{n, plural, one {# image} other {# images}}", { n: s.slices.length })}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}

      {got && !got.series.length ? (
        <p className="h-warn" role="status">
          {got.unsupported
            ? t("These scans use a compression that can’t be shown here yet. Ask the hospital for an uncompressed DICOM copy.")
            : t("No CT or MRI images were found. Choose the DICOM files, the whole disc folder, or a zip of it.")}
        </p>
      ) : null}
      {got?.series.length && got.unsupported + got.skipped ? (
        <p className="h-warn" role="status">
          {t("{n, plural, one {# file} other {# files}} couldn’t be shown, so this scan may be incomplete.", {
            n: got.unsupported + got.skipped,
          })}
        </p>
      ) : null}

      <section className="h-card">
        {series ? null : (
          <>
            <h2>{t("Open a scan from your hospital")}</h2>
            <p className="h-help">
              {t(
                "Hospitals hand out CT and MRI images as DICOM files, on a disc, a USB stick or as a download. Open the whole folder or its zip.",
              )}
            </p>
          </>
        )}
        {busy ? (
          <p className="h-m" role="status">
            {t("Reading files: {done, number} of {total, number}", { done: state.done, total: state.total })}
          </p>
        ) : null}
        <div className="h-actions">
          <Button variant={series ? "ghost" : "primary"} disabled={busy} onClick={() => files.current?.click()}>
            {t("Choose files or a zip")}
          </Button>
          {folders ? (
            <Button variant="ghost" disabled={busy} onClick={() => folder.current?.click()}>
              {t("Choose a folder")}
            </Button>
          ) : null}
        </div>
        <p className="h-help">
          {t("The images are opened on this device only. They aren’t uploaded or saved, so choose the files again next time.")}
        </p>
      </section>

      <section className="h-card">
        <h2>{t("What does the scan say?")}</h2>
        <p className="h-help">
          {t(
            "AI can’t read CT or MRI images reliably yet, so PhysiMind doesn’t interpret them. Upload the radiologist’s written report and the health assistant explains it.",
          )}
        </p>
        <div className="h-actions">
          <Button onClick={() => deps.shell.go("health/chat/new")}>{t("Explain a written report")}</Button>
        </div>
      </section>
    </div>
  );
}
