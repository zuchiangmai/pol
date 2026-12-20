import { formatLivePackForMinutes, formatLiveReportSummary, recordSlug } from "@pol/app-kit";
import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArcEvent, Archive, Block } from "../model.ts";
import { AddTo } from "./add-to.tsx";
import { designOf } from "./ai.ts";
import { AutoSheet } from "./auto.tsx";
import { zoneOk } from "./lib/ev.ts";
import { linkParts } from "./lib/link.ts";
import { cleanPoster, draftPoster, drawPoster, type Poster, posterCatalog, posterThemes } from "./lib/poster.ts";
import { clock, speaker } from "./lib/tape.ts";
import type { ArchiveFace, ArchiveProps, Names, Shown, T } from "./store.ts";

export type SheetAsk =
  | { readonly kind: "channel"; readonly owner: string }
  | { readonly kind: "addTo"; readonly ids: readonly string[] }
  | { readonly kind: "connect"; readonly target: string }
  | { readonly kind: "drop"; readonly id: string; readonly after?: () => void }
  | { readonly kind: "minutes"; readonly chan: string; readonly ids: readonly string[] }
  | { readonly kind: "poster"; readonly chan: string; readonly ids: readonly string[] }
  | { readonly kind: "auto"; readonly chan: string }
  | { readonly kind: "dropChan"; readonly chan: string };
export type Ask = (sheet: SheetAsk) => void;

type Face = Pick<
  ArchiveFace,
  | "newChannel"
  | "connect"
  | "autoCollect"
  | "mark"
  | "dropChannel"
  | "design"
  | "addText"
  | "addCanvas"
  | "fileUrl"
  | "savePng"
  | "loadTapes"
  | "loadReports"
>;

interface Common {
  readonly w: Archive;
  readonly names: Names;
  readonly face: Face;
  readonly close: () => void;
  readonly go: ArchiveProps["go"];
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

export function Sheets({ open, ...common }: Common & { readonly open: SheetAsk | null }): ReactNode {
  if (!open) return null;
  switch (open.kind) {
    case "channel":
      return <NewChannel {...common} owner={open.owner} />;
    case "addTo":
      return <AddTo {...common} ids={open.ids} />;
    case "connect":
      return <Connect {...common} target={open.target} />;
    case "drop":
      return <Drop {...common} id={open.id} {...(open.after ? { after: open.after } : {})} />;
    case "minutes":
      return <Minutes {...common} chan={open.chan} ids={open.ids} />;
    case "poster":
      return <PosterSheet {...common} chan={open.chan} ids={open.ids} />;
    case "auto":
      return <AutoSheet {...common} chan={open.chan} />;
    case "dropChan":
      return <DropChan {...common} chan={open.chan} />;
  }
}

function NewChannel({ w, face, close, go, t, owner }: Common & { readonly owner: string }): ReactNode {
  const [title, setTitle] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [set, setSet] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const yes = async (): Promise<void> => {
    if (busyRef.current) return;
    const name = title.trim();
    if (!name) {
      setErr(t("Enter a name."));
      input.current?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setErr("");
    try {
      const id = await face.newChannel(name, set, owner);
      close();
      go(`/archive/c/${recordSlug(id, name, [...w.chans.keys(), id])}`);
    } catch (x) {
      busyRef.current = false;
      setBusy(false);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on && !busyRef.current) close();
      }}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        input.current?.focus();
      }}
      title={t("New Collection")}
      closeLabel={t("Cancel")}
      closable={false}
      className="ar-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="ar-sheet-acts">
          <Button variant="primary" data-yes disabled={busy} onClick={() => void yes()}>
            {busy ? t("Saving…") : t("Create", { $ctx: "Button: create a new collection" })}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t("Cancel")}
          </Button>
        </div>
      }
    >
      <input
        className="ar-sheet-in"
        placeholder={t("Collection name")}
        maxLength={80}
        autoComplete="off"
        aria-label={t("Name", { $ctx: "collection name field" })}
        ref={input}
        aria-invalid={!!err && !title.trim()}
        required
        disabled={busy}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setErr("");
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          void yes();
        }}
      />
      {w.here?.steward ? (
        <label className="ar-only">
          <input type="checkbox" disabled={busy} checked={set} onChange={(e) => setSet(e.target.checked)} />
          <span>{t("Coordinators only")}</span>
        </label>
      ) : null}
    </Sheet>
  );
}

function Connect({ w, face, close, toast, t, target }: Common & { readonly target: string }): ReactNode {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const list = [...w.chans.values()]
    .filter((c) => c.id !== target && c.kind === "set" && c.may.add)
    .filter((c) => !query || c.title.toLowerCase().includes(query))
    .sort((a, b) => Number((b.owner ?? b.by) === w.me) - Number((a.owner ?? a.by) === w.me) || b.updated - a.updated);
  const put = async (to: string, on: boolean): Promise<void> => {
    try {
      await face.connect(to, target, on);
    } catch (x) {
      toast(said(x), true);
    }
  };
  const search = t("Search", { $ctx: "Search field" });
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("Add to a Collection")}
      closeLabel={t("Done")}
      closable={false}
      className="ar-sheet"
      actions={
        <div className="ar-sheet-acts">
          <button type="button" className="ar-slink" onClick={close}>
            {t("Done")}
          </button>
        </div>
      }
    >
      <input
        className="ar-sheet-in"
        placeholder={search}
        autoComplete="off"
        aria-label={search}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="ar-conn">
        {list.length ? (
          list.map((c) => {
            const on = w.conns.has(`${c.id}|${target}`);
            return (
              <li key={c.id}>
                <span>
                  <b className={`vis-${c.kind}`}>{c.title || t("No name")}</b>{" "}
                  <span className="ar-sheet-meta">{t("{n, plural, one {# item} other {# items}}", { n: c.list.length })}</span>
                </span>
                <button type="button" className={on ? "ar-slink" : "ar-sbtn"} onClick={() => void put(c.id, !on)}>
                  {on ? t("Added") : t("Add", { $ctx: "Button: add to this event or collection" })}
                </button>
              </li>
            );
          })
        ) : (
          <li>
            <span className="ar-sheet-meta">{t("No collections to add it to")}</span>
          </li>
        )}
      </ul>
    </Sheet>
  );
}

function Removal({
  t,
  title,
  description,
  close,
  remove,
  hide,
}: Pick<Common, "t" | "close"> & {
  readonly title: string;
  readonly description: string;
  readonly remove: () => Promise<void>;
  readonly hide?: () => Promise<void>;
}): ReactNode {
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState<"drop" | "hide" | null>(null);
  const [err, setErr] = useState("");
  const run = async (what: "drop" | "hide"): Promise<void> => {
    if (pending.current) return;
    pending.current = true;
    setBusy(what);
    setErr("");
    try {
      if (what === "drop") await remove();
      else await hide?.();
    } catch (x) {
      pending.current = false;
      setBusy(null);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on && !pending.current) close();
      }}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        cancel.current?.focus();
      }}
      title={title}
      description={description}
      closeLabel={t("Cancel")}
      closable={false}
      className="ar-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="ar-sheet-acts">
          <Button variant="danger" data-yes disabled={!!busy} onClick={() => void run("drop")}>
            {busy === "drop" ? t("Working on it…") : t("Delete", { $ctx: "Button: confirm deleting an item" })}
          </Button>
          {hide ? (
            <Button disabled={!!busy} onClick={() => void run("hide")}>
              {busy === "hide" ? t("Working on it…") : t("Hide Instead")}
            </Button>
          ) : null}
          <Button ref={cancel} variant="ghost" disabled={!!busy} onClick={close}>
            {t("Cancel")}
          </Button>
        </div>
      }
    />
  );
}

function Drop({ w, face, close, t, id, after }: Common & { readonly id: string; readonly after?: () => void }): ReactNode {
  const b = w.blocks.get(id);
  if (!b) return null;
  const cityName =
    [
      ...new Set(
        b.in
          .map((x) => {
            const c = w.chans.get(x.chan);
            return c ? w.cities.get(c.kind === "event" ? (c.ev?.polis ?? "") : c.city)?.name : undefined;
          })
          .filter((n): n is string => !!n),
      ),
    ][0] || "";
  const mark = async (what: "drop" | "hide"): Promise<void> => {
    await face.mark(id, what);
    close();
    if (what === "drop") after?.();
  };
  return (
    <Removal
      t={t}
      close={close}
      remove={() => mark("drop")}
      {...(b.state !== "hide" && !b.private ? { hide: () => mark("hide") } : {})}
      title={t("Delete this item?")}
      description={
        cityName
          ? t("This deletes its text and file from {city}’s server and can’t be undone. The log keeps a record of the deletion.", {
              city: cityName,
              $key: true,
            })
          : t("This deletes its text and file from the server and can’t be undone. The log keeps a record of the deletion.", { $key: true })
      }
    />
  );
}

function DropChan({ w, face, close, go, t, chan }: Common & { readonly chan: string }): ReactNode {
  if (!w.chans.get(chan)) return null;
  return (
    <Removal
      t={t}
      close={close}
      remove={async () => {
        await face.dropChannel(chan);
        close();
        go("/archive");
      }}
      title={t("Delete this collection?")}
      description={t("The items in it are kept; only the collection is deleted. This can’t be undone.")}
    />
  );
}

const whenOf = (e: ArcEvent): string =>
  fmt.dateTime(e.start, { month: "long", day: "numeric", weekday: "short", ...clockOpts(), ...(zoneOk(e.tz) ? { timeZone: e.tz } : {}) });

type Status = { readonly text: string; readonly cls: string };
const IDLE: Status = { text: "", cls: "mp-st" };

function Minutes({ w, names, face, close, t, chan, ids }: Common & { readonly chan: string; readonly ids: readonly string[] }): ReactNode {
  const wRef = useRef(w);
  wRef.current = w;
  const c = w.chans.get(chan);
  const picked = useMemo(() => ids.map((id) => w.blocks.get(id)).filter((b): b is Block => !!b), [ids, w]);
  const priv = picked.some((b) => b.private);
  const design = designOf(w, chan, t);
  const on = design.on && !priv;
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [st, setSt] = useState<Status>(IDLE);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(!on);
  const go = async (): Promise<void> => {
    if (!on) {
      setErr(t("AI isn’t turned on in this city."));
      return;
    }
    setBusy(true);
    setReady(false);
    setErr("");
    setSt({ text: t("Working on it…"), cls: "mp-st busy" });
    try {
      const takeIds = picked.filter((b) => b.kind === "audio" && b.take !== "").map((b) => b.take);
      const reportIds = picked.filter((b) => b.kind === "report" && !!b.report).map((b) => b.report as string);
      if (takeIds.length > 0 || reportIds.length > 0) {
        await Promise.all([
          takeIds.length > 0 ? face.loadTapes?.(takeIds) : Promise.resolve(),
          reportIds.length > 0 ? face.loadReports?.(reportIds) : Promise.resolve(),
        ]);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const cur = wRef.current;
      const curPicked = ids.map((id) => cur.blocks.get(id)).filter((b): b is Block => !!b);
      const tapeStarts = curPicked
        .filter((b) => b.kind === "audio" && b.take !== "")
        .map((b) => cur.tapes.get(b.take)?.at)
        .filter((at): at is number => at !== undefined);
      const baseStart = tapeStarts.length > 0 ? Math.min(...tapeStarts) : c?.ev?.start;

      const mats = curPicked
        .map((b, i) => {
          const id = `m${i + 1}`;
          if (b.kind === "link") return { id, kind: "link", url: b.url, title: b.title };
          if (b.kind === "audio") {
            const tp = b.take ? cur.tapes.get(b.take) : undefined;
            if (!tp || tp.segs.length === 0) return null;
            const lines = tp.segs.map((s) => {
              const who = speaker(tp, s.sp, t);
              return `${clock(s.t)} ${who ? `${who}：` : ""}${s.text}`;
            });
            return { id, kind: "text", name: b.title || t("Recording"), text: lines.join("\n").slice(0, 60000) };
          }
          if (b.kind === "report") {
            const rep = b.report ? cur.reports?.get(b.report) : undefined;
            if (!rep) return null;
            const text = rep.pack
              ? formatLivePackForMinutes(rep.pack, rep.hiddenIds, (did) => names.of(did), baseStart)
              : formatLiveReportSummary(rep);
            return { id, kind: "text", name: b.title || t("Live"), text: text.slice(0, 60000) };
          }
          return b.kind === "image" || b.kind === "video" || b.kind === "file"
            ? null
            : { id, kind: "text", name: b.title, text: b.body.slice(0, 60000) };
        })
        .filter((m) => m !== null);
      const e = c?.kind === "event" ? c.ev : undefined;
      const payload = {
        v: 1,
        mode: "minutes",
        wish: "",
        themes: [],
        materials: mats,
        ...(design.city ? { polis: design.city } : {}),
        ...(e ? { event: { title: e.title, when: whenOf(e), place: e.place, host: names.of(e.host), about: e.about.slice(0, 1000) } } : {}),
      };
      const got = (await face.design(payload)) as { title?: unknown; text?: unknown } | null;
      setTitle(String(got?.title || t("Summary")).slice(0, 60));
      setBody(String(got?.text || "").slice(0, 20000));
      setSt({ text: t("Ready"), cls: "mp-st ok" });
      setReady(true);
    } catch (x) {
      setErr(said(x));
      setSt(IDLE);
    }
    setBusy(false);
  };
  const started = useRef(false);
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (on && !started.current) {
      started.current = true;
      void goRef.current();
    }
  }, [on]);
  const put = async (): Promise<void> => {
    const head = title.trim() || t("Summary");
    const text = body.trim();
    if (!text) {
      setErr(t("The summary is empty."));
      return;
    }
    try {
      await face.addText(
        chan,
        head.slice(0, 60),
        text,
        picked.map((b) => b.id),
        priv,
      );
      close();
    } catch (x) {
      setErr(said(x));
    }
  };
  if (!c) return null;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("Summary")}
      closeLabel={t("Close")}
      closable={false}
      className="ar-sheet mm-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <>
          <div className="mp-act">
            {on ? (
              <button type="button" className="ar-sbtn" disabled={busy} onClick={() => void go()}>
                {t("Redo Layout")}
              </button>
            ) : null}
            <button type="button" className="ar-sbtn primary" disabled={!ready} onClick={() => void put()}>
              {c.kind === "event" ? t("Add to This Event") : t("Add to This Collection")}
            </button>
          </div>
          {on ? (
            <p className="ar-sheet-meta">{t("Items are sent to DeepSeek.", { $key: true })}</p>
          ) : design.off ? (
            <p className="ar-sheet-meta city-off">{design.off}</p>
          ) : null}
        </>
      }
    >
      <div className="mm">
        <div className="mp-top">
          <span className={st.cls}>{st.text}</span>
        </div>
        <input
          className="ar-sheet-in"
          placeholder={t("Title")}
          aria-label={t("Title")}
          maxLength={60}
          autoComplete="off"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          className="ar-sheet-in mm-body"
          rows={14}
          aria-label={t("Summary")}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </div>
    </Sheet>
  );
}

function PosterSheet({
  w,
  names,
  face,
  close,
  t,
  chan,
  ids,
}: Common & { readonly chan: string; readonly ids: readonly string[] }): ReactNode {
  const c = w.chans.get(chan);
  const city = (c?.city && w.cities.get(c.city)) || null;
  const picked = useMemo(() => ids.map((id) => w.blocks.get(id)).filter((b): b is Block => !!b), [ids, w]);
  const priv = picked.some((b) => b.private);
  const design = designOf(w, chan, t);
  const on = design.on && !priv;
  const [p, setP] = useState<Poster>(() =>
    draftPoster(w, chan, ids, { cityName: city?.name || "", hostName: c ? c.byName || names.of(c.by) : "" }, t),
  );
  const [st, setSt] = useState<Status>(IDLE);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [putting, setPutting] = useState(false);
  const [rev, setRev] = useState(0);
  const [shown, setShown] = useState<ReadonlyMap<string, Shown>>(new Map());
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  useEffect(() => {
    let gone = false;
    const got = new Map<string, Shown>();
    void Promise.all(
      pickedRef.current
        .filter((b) => b.kind === "image" && b.pic)
        .map(async (b) => {
          const s = await face.fileUrl(b.pic, b.picType || "application/octet-stream").catch(() => undefined);
          if (!s) return;
          if (gone) s.release();
          else got.set(b.id, s);
        }),
    ).then(() => {
      if (!gone) setShown(new Map(got));
    });
    return () => {
      gone = true;
      for (const s of got.values()) s.release();
    };
  }, [face]);
  const srcOf = (id: string): string => shown.get(id)?.url || "";
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef<{ busy: boolean; again: boolean; p: Poster; src: string }>({ busy: false, again: false, p, src: "" });
  drawing.current.p = p;
  drawing.current.src = srcOf(p.photo);
  const draw = useCallback(async (): Promise<void> => {
    const d = drawing.current;
    const cv = canvas.current;
    if (!cv) return;
    if (d.busy) {
      d.again = true;
      return;
    }
    d.busy = true;
    try {
      await drawPoster(cv, d.p, d.src);
    } finally {
      d.busy = false;
      if (d.again) {
        d.again = false;
        void draw();
      }
    }
  }, []);
  useEffect(() => {
    void p;
    void shown;
    void draw();
  }, [p, shown, draw]);
  const edit = (k: "kicker" | "title" | "foot" | "lines", v: string): void =>
    setP((was) => ({
      ...was,
      [k]:
        k === "lines"
          ? v
              .split("\n")
              .map((x) => x.trim())
              .filter(Boolean)
              .slice(0, 3)
          : v,
    }));
  const again = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    setSt({ text: t("Working on it…"), cls: "mp-st busy" });
    try {
      const mats = picked
        .map((b, i) => {
          const id = `m${i + 1}`;
          if (b.kind === "image") return { id, kind: "image", name: b.title, w: b.w, h: b.h };
          if (b.kind === "video" || b.kind === "file") return null;
          return b.kind === "link"
            ? { id, kind: "link", url: b.url, title: b.title }
            : { id, kind: "text", name: b.title, text: b.body.slice(0, 4000) };
        })
        .filter((m) => m !== null);
      const e = c?.kind === "event" ? c.ev : undefined;
      const payload = {
        v: 1,
        mode: "poster",
        wish: "",
        themes: posterCatalog(t),
        materials: mats,
        ...(design.city ? { polis: design.city } : {}),
        ...(e
          ? {
              event: {
                title: e.title,
                when: whenOf(e),
                place: e.place,
                city: city?.name || "",
                host: names.of(e.host),
                about: e.about.slice(0, 1000),
              },
            }
          : {}),
      };
      const got = await face.design(payload);
      const images = picked.filter((b) => b.kind === "image");
      setP((was) =>
        cleanPoster(got, {
          photos: new Map(mats.filter((m) => m.kind === "image").map((m, i) => [m.id, images[i]?.id ?? ""])),
          fallback: was,
        }),
      );
      setRev((n) => n + 1);
      setSt({ text: t("Ready"), cls: "mp-st ok" });
    } catch (x) {
      setErr(said(x));
      setSt(IDLE);
    }
    setBusy(false);
  };
  const png = async (): Promise<void> => {
    await draw();
    if (canvas.current) face.savePng(canvas.current, `${(p.title || t("Poster")).replace(/\s+/g, "")}.png`);
  };
  const put = async (): Promise<void> => {
    const cv = canvas.current;
    if (!cv) return;
    setPutting(true);
    setErr("");
    try {
      await draw();
      await face.addCanvas(
        chan,
        cv,
        t("Poster · {title}", { title: p.title.replace(/\n/g, "") }).slice(0, 60),
        picked.map((b) => b.id),
        priv,
      );
      close();
    } catch (x) {
      setErr(said(x));
      setPutting(false);
    }
  };
  const field = (k: "kicker" | "title" | "foot" | "lines") => ({
    defaultValue: k === "lines" ? p.lines.join("\n") : p[k],
    onChange: (e: { readonly target: { readonly value: string } }) => edit(k, e.target.value),
  });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("Poster")}
      closeLabel={t("Close")}
      closable={false}
      className="ar-sheet mp-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <>
          <div className="mp-act">
            {on ? (
              <button type="button" className="ar-sbtn" disabled={busy} onClick={() => void again()}>
                {t("Redo Layout")}
              </button>
            ) : null}
            <button type="button" className="ar-sbtn" onClick={() => void png()}>
              PNG
            </button>
            <button type="button" className="ar-sbtn primary" disabled={putting} onClick={() => void put()}>
              {c?.kind === "event" ? t("Add to This Event") : t("Add to This Collection")}
            </button>
          </div>
          {on ? (
            <p className="ar-sheet-meta">{t("Items are sent to DeepSeek.", { $key: true })}</p>
          ) : design.off ? (
            <p className="ar-sheet-meta city-off">{design.off}</p>
          ) : null}
        </>
      }
    >
      <div className="mp">
        <div className="mp-prev">
          <canvas ref={canvas} className="mp-cv" width="1080" height="1350" role="img" aria-label={t("Poster")} />
        </div>
        <div className="mp-side">
          <div className="mp-top">
            <span className={st.cls}>{st.text}</span>
          </div>
          <h3 className="mp-h">{t("Style")}</h3>
          <div className="mp-themes">
            {posterThemes(t).map((th) => (
              <button
                type="button"
                key={th.id}
                className={`mp-th${th.id === p.theme ? " on" : ""}`}
                style={{ "--bg": th.bg, "--ink": th.ink, "--ac": th.accent } as CSSProperties}
                onClick={() => setP((was) => ({ ...was, theme: th.id }))}
              >
                <i>Aa</i>
                <span>{th.name}</span>
              </button>
            ))}
          </div>
          <div className="mp-fields" key={rev}>
            <input
              className="ar-sheet-in"
              placeholder={t("Top line")}
              aria-label={t("Top line")}
              maxLength={20}
              autoComplete="off"
              {...field("kicker")}
            />
            <textarea
              className="ar-sheet-in"
              rows={2}
              placeholder={t("Headline")}
              aria-label={t("Headline")}
              maxLength={40}
              {...field("title")}
            />
            <textarea
              className="ar-sheet-in"
              rows={2}
              placeholder={t("Time and place, one per line")}
              aria-label={t("Body text")}
              {...field("lines")}
            />
            <input
              className="ar-sheet-in"
              placeholder={t("Bottom line")}
              aria-label={t("Bottom line")}
              maxLength={24}
              autoComplete="off"
              {...field("foot")}
            />
          </div>
          <h3 className="mp-h">{t("{n, plural, one {Made from # item} other {Made from # items}}", { n: picked.length })}</h3>
          <div className="mp-srcs">
            {picked.map((b) =>
              b.kind === "image" && srcOf(b.id) ? (
                <button
                  type="button"
                  key={b.id}
                  className={`mp-s pic${p.photo === b.id ? " on" : ""}`}
                  aria-label={t("Use This Image")}
                  onClick={() => setP((was) => ({ ...was, photo: was.photo === b.id ? "" : b.id }))}
                >
                  <img src={srcOf(b.id)} alt="" />
                </button>
              ) : (
                <span key={b.id} className="mp-s">
                  <span>{b.kind === "link" ? linkParts(b).main : b.body || b.title}</span>
                </span>
              ),
            )}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
