import { CAMERA_IMAGE_ACCEPT } from "@pol/app-kit";
import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { SHORT_ID, shortlist, twins } from "../guests.ts";
import { type CoverChoice, CREW_MAX, type Ev, GUESTS_MAX, MODS_MAX } from "../model.ts";
import { eventKeyOf, venueQrOf } from "../select.ts";
import { COPY, OUT } from "./icons.tsx";
import { acceptsGuestUploads, cityOf, coverOf, type Dump, errorText, evSlug, handleOf, type Kit, residents } from "./kit.ts";
import { hueOf, MOTIF_NAMES, MOTIFS, mapLinks, matchNames, motifOf, pickable, TINT_NAMES, TINTS } from "./lib/ev.ts";
import { snapOfKit } from "./manage/ui.tsx";
import { Mark } from "./parts.tsx";

export interface Style {
  readonly tint: string;
  readonly motif: string;
}
type CoverPick = { readonly file: File } | { readonly file?: undefined; readonly id: string };

export type SheetSpec =
  | { readonly kind: "invite"; readonly e: Ev }
  | { readonly kind: "checkin-qr"; readonly e: Ev }
  | { readonly kind: "scan" }
  | { readonly kind: "map"; readonly place: string }
  | { readonly kind: "cover"; readonly e: Ev }
  | { readonly kind: "style"; readonly e: Ev }
  | { readonly kind: "people"; readonly e: Ev; readonly key: "crew" | "guests" }
  | { readonly kind: "speaker"; readonly e: Ev; readonly i: number }
  | { readonly kind: "dump"; readonly dump: Dump };

export function Sheets({ k, spec, close }: { readonly k: Kit; readonly spec: SheetSpec | null; readonly close: () => void }): ReactNode {
  if (!spec) return null;
  const p = { k, close };
  switch (spec.kind) {
    case "invite":
      return <Invite {...p} e={k.world.get(spec.e.id) ?? spec.e} />;
    case "checkin-qr":
      return <CheckinQrSheet {...p} e={spec.e} />;
    case "scan":
      return <Scan {...p} />;
    case "map":
      return <MapSheet {...p} place={spec.place} />;
    case "cover":
      return <CoverSheet {...p} e={spec.e} />;
    case "style":
      return <EventStyle {...p} e={spec.e} />;
    case "people":
      return <People {...p} id={spec.e.id} which={spec.key} />;
    case "speaker":
      return <SpeakerSheet {...p} e={spec.e} i={spec.i} />;
    case "dump":
      return <DumpSheet {...p} dump={spec.dump} />;
  }
}

type Props = { readonly k: Kit; readonly close: () => void };

function Paper({
  k,
  close,
  title,
  err = "",
  children,
}: Props & { readonly title: string; readonly err?: string; readonly children: ReactNode }): ReactNode {
  return (
    <Sheet
      tone="warm"
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={title}
      closeLabel={k.t("Close")}
      {...(err ? { error: err } : {})}
      className="ev-sheet"
    >
      {children}
    </Sheet>
  );
}

function Invite({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  return (
    <Paper k={k} close={close} title={e.title || k.t("Invite")}>
      <EventShare k={k} e={e} close={close} />
    </Paper>
  );
}

export function EventShare({
  k,
  e,
  close,
  children,
}: {
  readonly k: Kit;
  readonly e: Ev;
  readonly close?: () => void;
  readonly children?: ReactNode;
}): ReactNode {
  const { t } = k;
  const [destination, setDestination] = useState<"event" | "upload">("event");
  const canUpload = k.world.has(e.id) && acceptsGuestUploads(k, e);
  const upload = canUpload && destination === "upload";
  const slug = evSlug(k, e);
  const url = k.a.publicUrl(`/events/${slug}${upload ? "/upload" : ""}`);
  const saveQr = async (): Promise<void> => {
    try {
      await k.a.saveQrImage(url, `${slug}-upload-qr.png`);
    } catch {
      k.toast(t("Couldn’t save the QR code. Copy the upload link instead."), true);
    }
  };
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  return (
    <>
      {canUpload ? (
        <fieldset className="ev-seg ev-qr-options" aria-label={t("Share")}>
          <button type="button" className={upload ? "" : "on"} aria-pressed={!upload} onClick={() => setDestination("event")}>
            {t("Public Page")}
          </button>
          <button type="button" className={upload ? "on" : ""} aria-pressed={upload} onClick={() => setDestination("upload")}>
            {t("Upload Materials")}
          </button>
        </fieldset>
      ) : null}
      <div className={close ? "ev-qr-box big" : "ev-qr-box"}>
        <Qr value={url} className="ev-qr" />
      </div>
      <p className="ev-sheet-meta center" aria-live="polite">
        {upload
          ? t("Scan to upload without signing in. The host reviews submissions before sharing them.")
          : close
            ? t("Residents: use Scan in the app. You don’t need to sign in again.")
            : t("Poster QR code: residents open it with Scan in the app.")}
      </p>
      <div className="ev-sheet-acts center">
        {upload ? (
          <button type="button" className="ev-sbtn primary" onClick={saveQr}>
            {t("Save QR Code")}
          </button>
        ) : null}
        <button type="button" className={upload ? "ev-sbtn" : "ev-sbtn primary"} onClick={copy}>
          {upload ? t("Copy Upload Link") : t("Copy Link")}
        </button>
        {k.a.canShare() ? (
          <button type="button" className="ev-sbtn" onClick={() => void k.a.share(e.title, url)}>
            {t("Share")}
          </button>
        ) : null}
        {close ? (
          <button type="button" className="ev-slink" onClick={close}>
            {t("Close")}
          </button>
        ) : null}
      </div>
      {upload ? null : children}
    </>
  );
}

function CheckinQrSheet({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const { t } = k;
  const venue = venueQrOf(snapOfKit(k), eventKeyOf(e));
  if (!venue.ok)
    return (
      <Paper k={k} close={close} title={t("Venue Check-in QR")} err={errorText(venue.error)}>
        {null}
      </Paper>
    );
  const url = k.a.publicUrl(venue.data.payload);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  return (
    <Paper k={k} close={close} title={t("Venue Check-in QR")}>
      <div className="ev-qr-box big">
        <Qr value={url} className="ev-qr" />
      </div>
      <p className="ev-sheet-meta center">{t("Display on screen or print at the venue so guests can scan to check in.")}</p>
      <div className="ev-sheet-acts center">
        <button type="button" className="ev-sbtn primary" onClick={copy}>
          {t("Copy Link")}
        </button>
        <button type="button" className="ev-slink" onClick={close}>
          {t("Close")}
        </button>
      </div>
    </Paper>
  );
}

const APP_LINK = /^\/(events|poap|live|archive|passport|kiln|agora|garden|friends|embassy|clock|zutalk|health)(\/[^\s]*)?$/;
const TICKET = "os:ticket:";
function Scan({ k, close }: Props): ReactNode {
  const { t } = k;
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const done = useRef(false);
  const openLink = (s: string): boolean => {
    let u: URL;
    try {
      u = new URL(s.trim());
    } catch {
      return false;
    }
    const path = u.pathname.replace(/\/+$/, "");
    const joinCity = /^\/(?:passport\/)?join\/([^/\s?#]+)$/.exec(path);
    const joinHere = /^\/(?:passport\/)?join$/.test(path) && u.hash.length > 1;
    const atInvite = /^\/@[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/i.test(path) && u.hash.length > 1;
    if (!/^https?:$/.test(u.protocol) || !(joinCity || joinHere || atInvite || APP_LINK.test(path))) return false;
    if (k.a.ours(u.href)) {
      k.go(
        joinCity ? `/passport/join/${joinCity[1]}${u.hash}` : joinHere ? `/join${u.hash}` : atInvite ? `${path}${u.hash}` : path + u.search,
      );
    } else k.a.openOutside(u.href);
    return true;
  };
  const took = (s: string): true | string => {
    if (openLink(s)) return true;
    const link = /\/events\/([^?\s#]+)(\?[^\s#]*)?/.exec(s);
    if (link?.[1]) {
      k.go(`/events/${decodeURIComponent(link[1])}${link[2] ?? ""}`);
      return true;
    }
    if (s.startsWith(TICKET)) return t("This code is for a host to scan.");
    return t("Not an event code");
  };
  const take = (s: string): void => {
    if (done.current) return;
    const r = took(s.trim());
    if (r === true) {
      done.current = true;
      close();
    } else setErr(r || t("This code isn’t valid."));
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  const cam = useCallback((node: HTMLDivElement | null) => (node ? k.a.lens(node, (s) => takeRef.current(s)) : undefined), [k.a.lens]);
  const ok = (): void => {
    if (code.trim()) take(code);
    else setErr(t("Paste it first."));
  };
  return (
    <Paper k={k} close={close} title={t("Scan Code")} err={err}>
      <div className="cam" ref={cam} />
      <div className="ev-scan-row">
        <input
          className="ev-sheet-in"
          placeholder={t("Paste a code")}
          autoComplete="off"
          aria-label={t("Paste a code")}
          value={code}
          onChange={(x) => {
            setCode(x.target.value);
            setErr("");
          }}
          onKeyDown={(x) => {
            if (x.key === "Enter") ok();
          }}
        />
        <button type="button" className="ev-sbtn primary" onClick={ok}>
          {t("OK")}
        </button>
      </div>
    </Paper>
  );
}

function MapSheet({ k, close, place }: Props & { readonly place: string }): ReactNode {
  const { t } = k;
  const name = place.trim().replace(/\s+/g, " ");
  const [osm, g] = mapLinks(place);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(name)) {
      k.toast(t("Copied"));
      close();
    } else k.toast(t("Couldn’t copy."), true);
  };
  const row = (href: string, mark: ReactNode, cls: string, title: string, sub: string): ReactNode => (
    <li>
      <a className="ev-map-go" href={href} target="_blank" rel="noopener noreferrer" onClick={close}>
        <span className={`ev-map-mark ${cls}`}>{mark}</span>
        <span className="ev-map-t">
          <b>{title}</b>
          {sub ? <span>{sub}</span> : null}
        </span>
        {OUT}
      </a>
    </li>
  );
  return (
    <Paper k={k} close={close} title={name}>
      <ul className="ev-map-pick">
        {osm ? row(osm.href, "OSM", "osm", "OpenStreetMap", t("Open-source map")) : null}
        {g ? row(g.href, "G", "g", t("Google Maps"), "") : null}
        <li>
          <button type="button" className="ev-map-go" onClick={copy}>
            <span className="ev-map-mark">{COPY}</span>
            <span className="ev-map-t">
              <b>{t("Copy Location")}</b>
            </span>
          </button>
        </li>
      </ul>
    </Paper>
  );
}

function CoverSheet({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const [pics, setPics] = useState<readonly CoverChoice[]>([]);
  const evRef = useRef(e);
  evRef.current = e;
  useEffect(() => {
    void e.id;
    let gone = false;
    k.a.covers(evRef.current.id).then(
      (list) => {
        if (!gone) setPics(list);
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [e.id, k.a.covers]);
  const pick = (got: CoverPick): void => {
    const run = async (): Promise<void> => {
      if (got.file) await k.a.uploadCover(e.id, await k.a.picture(got.file));
      else if (got.id !== e.cover) await k.a.edit(e.id, { cover: got.id });
    };
    run().catch((x: unknown) => k.toast((x as Error).message, true));
  };
  return <CoverPicker k={k} close={close} pics={pics} on={e.cover} has={!!e.cover} pick={pick} />;
}

function CoverPicker({
  k,
  close,
  pics,
  on,
  has,
  pick,
}: Props & {
  readonly pics: readonly CoverChoice[];
  readonly on: string;
  readonly has: boolean;
  readonly pick: (got: CoverPick) => void;
}): ReactNode {
  const { t } = k;
  const file = useRef<HTMLInputElement>(null);
  const got = (x: CoverPick): void => {
    close();
    pick(x);
  };
  return (
    <Paper k={k} close={close} title={t("Cover")}>
      <div className="ev-cov-up">
        <button type="button" className="ev-sbtn primary" onClick={() => file.current?.click()}>
          {t("Choose Image")}
        </button>
        <input
          ref={file}
          type="file"
          accept={CAMERA_IMAGE_ACCEPT}
          hidden
          onChange={(x) => {
            const f = x.target.files?.[0];
            if (f) got({ file: f });
          }}
        />
      </div>
      {pics.length ? (
        <>
          <h4 className="ev-cov-h">{t("Or choose one from Archive")}</h4>
          <div className="ev-covers">
            {pics.map((b) => (
              <ArchivePicture key={b.id} k={k} b={b} on={b.id === on} pick={() => got({ id: b.id })} />
            ))}
          </div>
        </>
      ) : null}
      <div className="ev-sheet-acts">
        {has ? (
          <button type="button" className="ev-slink" onClick={() => got({ id: "" })}>
            {t("Remove Cover")}
          </button>
        ) : null}
        <button type="button" className="ev-slink" onClick={close}>
          {t("Close")}
        </button>
      </div>
    </Paper>
  );
}

function ArchivePicture({
  k,
  b,
  on,
  pick,
}: {
  readonly k: Kit;
  readonly b: CoverChoice;
  readonly on: boolean;
  readonly pick: () => void;
}): ReactNode {
  const src = k.useFile(b.id, b.type);
  if (!src) return null;
  return (
    <button type="button" className={`ev-cov${on ? " on" : ""}`} aria-label={b.title || k.t("Image")} onClick={pick}>
      <img src={src} alt="" />
    </button>
  );
}

function EventStyle({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const pick = (got: Style): void => {
    const body = {
      ...(got.tint && got.tint !== e.tint ? { tint: got.tint } : {}),
      ...(got.motif !== motifOf(e) ? { motif: got.motif } : {}),
    };
    if (Object.keys(body).length) k.a.edit(e.id, body).catch((x: unknown) => k.toast((x as Error).message, true));
  };
  return <StylePicker k={k} close={close} cur={{ tint: e.tint, motif: motifOf(e), h: hueOf(e) }} cover={!!coverOf(e)} pick={pick} />;
}

function StylePicker({
  k,
  close,
  cur,
  cover,
  pick,
}: Props & { readonly cur: Style & { readonly h: number }; readonly cover: boolean; readonly pick: (got: Style) => void }): ReactNode {
  const { t } = k;
  const [tint, setTint] = useState(cur.tint || "");
  const [motif, setMotif] = useState(cur.motif || "rings");
  const tints = TINT_NAMES(t);
  const motifs = MOTIF_NAMES(t);
  const h = tint ? (TINTS[tint] ?? cur.h) : cur.h;
  const dice = (): void => {
    const x = randomPair();
    setTint(x.tint);
    setMotif(x.motif);
  };
  return (
    <Paper k={k} close={close} title={t("Change Style")}>
      <span className="ev-poster ev-style-prev" data-motif={motif} style={{ "--h": String(h) } as CSSProperties} aria-hidden="true" />
      <h4 className="ev-style-h">{t("Color")}</h4>
      <div className="ev-tints">
        {Object.keys(TINTS).map((key) => (
          <button
            key={key}
            type="button"
            className="ev-tint"
            style={{ "--h": TINTS[key] } as CSSProperties}
            aria-label={tints[key]}
            title={tints[key]}
            aria-pressed={key === tint}
            onClick={() => setTint(key)}
          />
        ))}
      </div>
      <h4 className="ev-style-h">{t("Pattern")}</h4>
      <div className="ev-motifs">
        {MOTIFS.map((m) => (
          <button key={m} type="button" className="ev-motif" aria-pressed={m === motif} onClick={() => setMotif(m)}>
            <span className="ev-poster" data-motif={m} style={{ "--h": String(h) } as CSSProperties} aria-hidden="true" />
            <span>{motifs[m]}</span>
          </button>
        ))}
      </div>
      {cover ? <p className="ev-sheet-meta">{t("When there’s a cover image, the poster shows it.")}</p> : null}
      <div className="ev-sheet-acts">
        <button
          type="button"
          className="ev-sbtn primary"
          onClick={() => {
            close();
            pick({ tint, motif });
          }}
        >
          {t("OK")}
        </button>
        <button type="button" className="ev-sbtn" onClick={dice}>
          {t("Shuffle", { $ctx: "Button: randomly change the poster's colors and pattern" })}
        </button>
        <button type="button" className="ev-slink" onClick={close}>
          {t("Close")}
        </button>
      </div>
    </Paper>
  );
}
const randomPair = (): Style => {
  const tints = Object.keys(TINTS);
  return {
    tint: tints[Math.floor(Math.random() * tints.length)] ?? "teal",
    motif: MOTIFS[Math.floor(Math.random() * MOTIFS.length)] ?? "rings",
  };
};

function People({ k, close, id, which }: Props & { readonly id: string; readonly which: "crew" | "guests" }): ReactNode {
  const { t } = k;
  const crew = which === "crew";
  const going = which === "guests";
  const max = crew ? CREW_MAX : going ? GUESTS_MAX : MODS_MAX;
  const head = crew ? t("Recorders") : t("Add Guest");
  const [q, setQ] = useState("");
  const [names, setNames] = useState("");
  const [adding, setAdding] = useState(false);
  const [res, setRes] = useState<{
    readonly add: number;
    readonly miss: readonly { readonly name: string; readonly why: string }[];
  } | null>(null);
  const e = k.world.get(id);
  if (!e) return null;
  const listOf = (x: Ev): readonly string[] => (going ? x.guests.filter((who) => x.going.has(who)) : x.crew);
  const pool = (x: Ev): string[] => {
    const city = cityOf(k, x);
    const mine = listOf(x);
    return [...new Set([...mine, ...x.here.keys(), ...x.going.keys(), ...(city ? residents(k) : [])])].filter((who) =>
      pickable(x, who, { city, mine, going }),
    );
  };
  const mine = listOf(e);
  const want = q.trim();
  const { list: people, more } = shortlist(pool(e), {
    want,
    on: (who) => (going ? e.going.has(who) : mine.includes(who)),
    nameOf: (who) => k.nameOf(who),
    handleOf: (who) => handleOf(k, who),
  });
  const same = twins(people, (who) => k.nameOf(who));
  const flip = async (who: string): Promise<void> => {
    const x = k.a.latest(id) ?? e;
    const list = listOf(x);
    try {
      await k.a.edit(x.id, { [which]: list.includes(who) ? list.filter((y) => y !== who) : [...list, who] });
    } catch (err) {
      k.toast((err as Error).message, true);
    }
  };
  const add = async (): Promise<void> => {
    const x = k.a.latest(id) ?? e;
    const list = listOf(x);
    const { add: found, miss } = matchNames(names, pool(x), (who) => k.nameOf(who), x.going, max - list.length);
    if (!found.length && !miss.length) return;
    setAdding(true);
    try {
      if (found.length) await k.a.edit(x.id, { guests: [...list, ...found] });
      setNames("");
      setRes({ add: found.length, miss });
    } catch (err) {
      k.toast((err as Error).message, true);
    } finally {
      setAdding(false);
    }
  };
  const WHY: Readonly<Record<string, string>> = {
    none: t("No results"),
    many: t("More than one person has this name. Add them one by one below."),
    in: t("Signed up"),
    full: t("List full"),
  };
  return (
    <Paper k={k} close={close} title={head}>
      {going ? (
        <>
          <div className="ev-bulkadd">
            <textarea
              className="ev-sheet-in"
              rows={2}
              placeholder={t("Add multiple: separate names with commas")}
              aria-label={t("Add Multiple")}
              value={names}
              onChange={(x) => setNames(x.target.value)}
            />
            <button type="button" className="ev-sbtn primary" disabled={adding} onClick={() => void add()}>
              {t("Add")}
            </button>
          </div>
          {res ? (
            <div className="ev-bulkadd-res">
              <p>
                <b>{t("{n, plural, one {Added # person} other {Added # people}}", { n: res.add })}</b>
                {res.miss.length ? ` · ${t("{n, plural, one {# not added} other {# not added}}", { n: res.miss.length })}` : ""}
              </p>
              {res.miss.length ? (
                <ul className="ev-plain">
                  {res.miss.map((m) => (
                    <li key={m.name}>
                      <span>{m.name}</span>
                      <span className="m">{WHY[m.why]}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      <input
        className="ev-sheet-in"
        type="search"
        placeholder={t("Search by name or account")}
        autoComplete="off"
        aria-label={t("Search by name or account")}
        value={q}
        onChange={(x) => setQ(x.target.value)}
      />
      <ul className="ev-crew">
        {people.length ? (
          <>
            {people.map((who) => {
              const on = going ? e.going.has(who) : mine.includes(who);
              const full = !on && mine.length >= max;
              const self = going && on && !mine.includes(who);
              return (
                <li key={who}>
                  <span className="ev-crew-who">
                    <Mark who={who} size={24} />
                    {k.nameOf(who)}
                    {same.has(who) ? <span className="ev-id">{who.slice(0, SHORT_ID)}</span> : null}
                  </span>
                  {self ? (
                    <span className="ev-tag ok">{t("Signed up")}</span>
                  ) : (
                    <button type="button" className={on ? "ev-slink" : "ev-sbtn primary"} disabled={full} onClick={() => void flip(who)}>
                      {on
                        ? t("Remove", { $ctx: "Button: stop this person from being a recorder" })
                        : crew
                          ? t("Make Recorder")
                          : t("Sign Them Up")}
                    </button>
                  )}
                </li>
              );
            })}
            {more ? (
              <li className="ev-more">
                <span className="ev-sheet-meta">{t("Keep typing a name to find more.")}</span>
              </li>
            ) : null}
          </>
        ) : (
          <li>
            <span className="ev-sheet-meta">{want ? t("No results") : t("No one to choose")}</span>
          </li>
        )}
      </ul>
      <div className="ev-sheet-acts">
        <button type="button" className="ev-slink" onClick={close}>
          {t("Done")}
        </button>
      </div>
    </Paper>
  );
}

function SpeakerSheet({ k, close, e: e0, i }: Props & { readonly e: Ev; readonly i: number }): ReactNode {
  const { t } = k;
  const x0 = e0.agenda[i];
  const [who, setWho] = useState(x0 && !x0.by ? x0.who : "");
  if (!x0) return null;
  const city = cityOf(k, e0);
  const people = [...new Set([k.me, ...(city ? residents(k) : []), ...e0.going.keys(), ...e0.here.keys()])].filter(Boolean);
  const put = async (patch: { readonly who: string; readonly by?: string }): Promise<void> => {
    const e = k.a.latest(e0.id);
    const x = e?.agenda[i];
    if (!e || !x || x.at !== x0.at) {
      k.toast(t("The agenda was just updated. Try again."), true);
      return;
    }
    const { by: _, ...rest } = x;
    try {
      await k.a.edit(e.id, { agenda: e.agenda.map((y, j) => (j === i ? { ...rest, ...patch } : y)) });
      close();
    } catch (err) {
      k.toast((err as Error).message, true);
    }
  };
  return (
    <Paper k={k} close={close} title={t("Speaker")}>
      <div className="ev-say">
        <input
          className="ev-sheet-in"
          maxLength={80}
          placeholder={t("Enter a name")}
          value={who}
          autoComplete="off"
          aria-label={t("Enter a name")}
          onChange={(x) => setWho(x.target.value)}
          onKeyDown={(x) => {
            if (x.key === "Enter") void put({ who: who.trim() });
          }}
        />
        <button type="button" className="ev-sbtn primary" onClick={() => void put({ who: who.trim() })}>
          {t("Use", { $ctx: "Button: use the typed name as the speaker" })}
        </button>
      </div>
      <ul className="ev-picks">
        {people.map((id) => (
          <li key={id}>
            <button type="button" className={`ev-pick${x0.by === id ? " on" : ""}`} onClick={() => void put({ by: id, who: k.nameOf(id) })}>
              <Mark who={id} size={24} />
              <span className="ev-pick-name">{k.nameOf(id)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="ev-sheet-acts">
        {x0.by || x0.who ? (
          <button type="button" className="ev-slink" onClick={() => void put({ who: "" })}>
            {t("No Speaker", { $ctx: "Button: leave the speaker blank for this segment" })}
          </button>
        ) : null}
        <button type="button" className="ev-slink" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
    </Paper>
  );
}

function DumpSheet({ k, close, dump }: Props & { readonly dump: Dump }): ReactNode {
  const { t } = k;
  const pre = useRef<HTMLPreElement>(null);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(dump.text)) {
      k.toast(t("Copied"));
      return;
    }
    const node = pre.current;
    const sel = node?.ownerDocument.getSelection();
    if (node && sel) {
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    k.toast(t("Selected. Copy it manually."));
  };
  return (
    <Paper k={k} close={close} title={dump.name}>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long file scrolls by the keyboard too */}
      <pre ref={pre} className="ev-dump" tabIndex={0}>
        {dump.text}
      </pre>
      <div className="ev-sheet-acts">
        <button type="button" className="ev-sbtn primary" onClick={() => void copy()}>
          {t("Copy")}
        </button>
        <button type="button" className="ev-slink" onClick={close}>
          {t("Close")}
        </button>
      </div>
    </Paper>
  );
}
