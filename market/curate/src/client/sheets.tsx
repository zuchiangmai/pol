import type { FoldedFormEntry } from "@pol/app-kit";
import { isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { type CurateEvent, WHY_MAX } from "../model.ts";
import { COPY, Ico, OUT } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { mapLinks } from "./lib/ev.ts";

/** Which sheet is open, with what it is about. */
export type SheetSpec =
  | { readonly kind: "back"; readonly list: readonly CurateEvent[]; readonly note?: string; readonly done: (signed: boolean) => void }
  | { readonly kind: "trash"; readonly list: readonly CurateEvent[]; readonly done: (signed: boolean) => void }
  | { readonly kind: "map"; readonly place: string }
  | {
      readonly kind: "qr";
      readonly title: string;
      readonly slug: string;
      readonly mode: "feedback" | "event";
      readonly from: string;
      readonly allowEventMode?: boolean;
    }
  | { readonly kind: "host-qr"; readonly from: string }
  | { readonly kind: "comment"; readonly title: string; readonly entries: readonly FoldedFormEntry[]; readonly index: number };

/** The sheet open now, if one is. */
export function Sheets({ k, spec, close }: { readonly k: Kit; readonly spec: SheetSpec | null; readonly close: () => void }): ReactNode {
  if (!spec) return null;
  const p = { k, close };
  switch (spec.kind) {
    case "back":
      return <SendBack {...p} list={spec.list} {...(spec.note === undefined ? {} : { note: spec.note })} done={spec.done} />;
    case "trash":
      return <TrashSheet {...p} list={spec.list} done={spec.done} />;
    case "map":
      return <MapSheet {...p} place={spec.place} />;
    case "qr":
      return <QrSheet {...p} spec={spec} />;
    case "host-qr":
      return <HostQrSheet {...p} spec={spec} />;
    case "comment":
      return <CommentSheet {...p} spec={spec} />;
  }
}

type Props = { readonly k: Kit; readonly close: () => void };

function Paper({
  k,
  close,
  title,
  description,
  extraClass = "",
  busy = false,
  err = "",
  children,
}: Props & {
  readonly title: string;
  readonly description?: string;
  readonly extraClass?: string;
  readonly busy?: boolean;
  readonly err?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(on) => (on || busy ? undefined : close())}
      title={title}
      {...(description ? { description } : {})}
      closeLabel={k.t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className={extraClass ? `cu-sheet ${extraClass}` : "cu-sheet"}
    >
      {children}
    </Sheet>
  );
}

const routeWithFrom = (path: string, from: string): string =>
  isSafeInternalRoute(path) && isSafeInternalRoute(from) ? withFrom(path, from) : path;

function QrSheet({ k, close, spec }: Props & { readonly spec: Extract<SheetSpec, { kind: "qr" }> }): ReactNode {
  const { t } = k;
  const allowEvent = spec.allowEventMode !== false;
  const isFb = !allowEvent || spec.mode === "feedback";
  const title = spec.title || t("This event");
  const path = isFb ? `/events/${spec.slug}/feedback` : `/events/${spec.slug}`;
  const url = k.a.publicUrl(path);
  const shortUrl = url.replace(/^https?:\/\//, "");
  const href = routeWithFrom(path, spec.from);

  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };

  const save = async (): Promise<void> => {
    const label = isFb ? t("Feedback QR") : t("Event QR");
    if (await k.a.saveQrImage(title, label, url)) k.toast(t("Image saved"));
    else k.toast(t("Couldn’t save."), true);
  };

  return (
    <Paper k={k} close={close} title={title} extraClass="cu-qr-sheet">
      {allowEvent ? (
        <div className="cu-seg cu-qr-seg" role="tablist" aria-label={title}>
          <button
            type="button"
            role="tab"
            aria-selected={isFb}
            className={isFb ? "on" : ""}
            onClick={() => k.open({ ...spec, mode: "feedback" })}
          >
            {t("Feedback QR")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isFb}
            className={isFb ? "" : "on"}
            onClick={() => k.open({ ...spec, mode: "event" })}
          >
            {t("Event QR")}
          </button>
        </div>
      ) : null}
      <div className="cu-qr-box">
        <Qr value={url} className="cu-qr-big" />
      </div>
      <a className="cu-fb-url center" href={href} onClick={close}>
        <span>{shortUrl}</span>
        <Ico name="open" size={14} />
      </a>
      <div className="cu-sheet-acts cu-qr-acts">
        <button type="button" className="cu-b primary" onClick={() => void copy()}>
          {t("Copy Link")}
        </button>
        <button type="button" className="cu-b ghost" onClick={() => void save()}>
          {t("Save Image")}
        </button>
      </div>
    </Paper>
  );
}

function HostQrSheet({ k, close, spec }: Props & { readonly spec: Extract<SheetSpec, { kind: "host-qr" }> }): ReactNode {
  const { t, c } = k;
  const path = "/events/host-apply";
  const url = k.a.publicUrl(path);
  const shortUrl = url.replace(/^https?:\/\//, "");
  const href = routeWithFrom(path, spec.from);
  const title = t("Apply to Host");

  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };

  const save = async (): Promise<void> => {
    if (await k.a.saveQrImage(c.name, title, url)) k.toast(t("Image saved"));
    else k.toast(t("Couldn’t save."), true);
  };

  return (
    <Paper k={k} close={close} title={title} extraClass="cu-qr-sheet">
      <div className="cu-qr-box">
        <Qr value={url} className="cu-qr-big" />
      </div>
      <a className="cu-fb-url center" href={href} onClick={close}>
        <span>{shortUrl}</span>
        <Ico name="open" size={14} />
      </a>
      <div className="cu-sheet-acts cu-qr-acts">
        <button type="button" className="cu-b primary" onClick={() => void copy()}>
          {t("Copy Link")}
        </button>
        <button type="button" className="cu-b ghost" onClick={() => void save()}>
          {t("Save Image")}
        </button>
      </div>
    </Paper>
  );
}

function CommentSheet({ k, close, spec }: Props & { readonly spec: Extract<SheetSpec, { kind: "comment" }> }): ReactNode {
  const { t } = k;
  const total = spec.entries.length;
  const idx = Math.max(0, Math.min(total - 1, spec.index));
  const entry = spec.entries[idx];
  if (!entry) return null;

  const highlights = typeof entry.answers.highlights === "string" ? entry.answers.highlights : "";
  const issues = typeof entry.answers.issues === "string" ? entry.answers.issues : "";
  const goTo = (nextIdx: number): void => k.open({ ...spec, index: nextIdx });
  const onKey = (ev: KeyboardEvent<HTMLElement>): void => {
    if (ev.key === "ArrowLeft" && idx > 0) {
      ev.preventDefault();
      goTo(idx - 1);
    } else if (ev.key === "ArrowRight" && idx + 1 < total) {
      ev.preventDefault();
      goTo(idx + 1);
    }
  };

  return (
    <Paper
      k={k}
      close={close}
      title={k.nameOf(entry.by)}
      description={`${spec.title} · ${fmt.dateTime(entry.at)}`}
      extraClass="cu-comment-sheet"
    >
      <section className="cu-cm-body" aria-label={t("Feedback")} onKeyDown={onKey}>
        {entry.pending ? (
          <div className="cu-form-tags">
            <i className="cu-tag">{t("Not sent yet")}</i>
          </div>
        ) : null}

        <dl className="cu-cm-scores">
          <div>
            <dt>{t("Overall")}</dt>
            <dd>★ {String(entry.answers.overall ?? "—")}</dd>
          </div>
          <div>
            <dt>{t("Comms")}</dt>
            <dd>★ {String(entry.answers.communication ?? "—")}</dd>
          </div>
          <div>
            <dt>{t("Support")}</dt>
            <dd>★ {String(entry.answers.support ?? "—")}</dd>
          </div>
        </dl>

        {highlights ? (
          <div className="cu-cm-sec">
            <span>{t("Highlights")}</span>
            <p className="cu-fb-txt" dir="auto">
              {highlights}
            </p>
          </div>
        ) : null}

        {issues ? (
          <div className="cu-cm-sec">
            <span>{t("Suggestions")}</span>
            <p className="cu-fb-txt" dir="auto">
              {issues}
            </p>
          </div>
        ) : null}

        {!highlights && !issues ? <p className="cu-sheet-meta">{t("Rated")}</p> : null}

        {total > 1 ? (
          <div className="cu-cm-nav">
            <button type="button" className="cu-b sm ghost" disabled={idx <= 0} onClick={() => goTo(idx - 1)}>
              {t("Previous")}
            </button>
            <span className="cu-cm-pos">
              {idx + 1} / {total}
            </span>
            <button type="button" className="cu-b sm ghost" disabled={idx + 1 >= total} onClick={() => goTo(idx + 1)}>
              {t("Next")}
            </button>
          </div>
        ) : null}
      </section>
    </Paper>
  );
}

function SendBack({ k, close, list, note, done }: Props & Pick<Extract<SheetSpec, { kind: "back" }>, "list" | "note" | "done">): ReactNode {
  const { t } = k;
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const e = list[0];
  if (!e) return null;
  const off = e.review === "ok";
  const one = list.length === 1;
  const title = e.title || t("This event");
  const head = off
    ? one
      ? t("Close “{title}”", { title })
      : t("Close {n, plural, one {# Event} other {# Events}}", { n: list.length })
    : one
      ? t("Decline “{title}”", { title })
      : t("Decline {n, plural, one {# event} other {# events}}", { n: list.length });
  const shut = (): void => {
    done(false);
    close();
  };
  const yes = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const cleanWhy = why.trim().slice(0, WHY_MAX);
      await (note ? k.a.decline(list, cleanWhy, note) : k.a.decline(list, cleanWhy));
      done(true);
      close();
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };
  return (
    <Paper k={k} close={shut} title={head} busy={busy} err={err}>
      <textarea
        className="cu-sheet-in"
        rows={3}
        maxLength={WHY_MAX}
        placeholder={t("Reason (optional)")}
        aria-label={t("Reason")}
        value={why}
        onChange={(x) => setWhy(x.target.value)}
        // biome-ignore lint/a11y/noAutofocus: the sheet opens to be written in, as V0.2's put the cursor there
        autoFocus
      />
      <div className="cu-sheet-acts">
        <button type="button" className="cu-b primary" disabled={busy} onClick={() => void yes()}>
          {off ? t("Close Event") : t("Decline", { $ctx: "Button: keep this event out of the city calendar" })}
        </button>
        <button type="button" className="cu-b ghost" onClick={shut}>
          {t("Cancel")}
        </button>
      </div>
      <p className="cu-sheet-meta">{t("Sent to this city and the hosts")}</p>
    </Paper>
  );
}

function TrashSheet({ k, close, list, done }: Props & Pick<Extract<SheetSpec, { kind: "trash" }>, "list" | "done">): ReactNode {
  const { t } = k;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const first = list[0];
  if (!first) return null;
  const one = list.length === 1;
  const head = one
    ? t("Delete “{title}”?", { title: first.title || t("This event") })
    : t("Delete {n, plural, one {# event} other {# events}}?", { n: list.length });
  const shut = (): void => {
    done(false);
    close();
  };
  const yes = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      for (const e of list) await k.a.bin(e, true);
      done(true);
      close();
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };
  return (
    <Paper k={k} close={shut} title={head} busy={busy} err={err}>
      {list.some((e) => e.src) ? (
        <p className="cu-sheet-meta">{t("It won’t be brought in automatically again. You can restore it from Deleted.")}</p>
      ) : null}
      <div className="cu-sheet-acts">
        <button type="button" className="cu-b danger" disabled={busy} onClick={() => void yes()}>
          {t("Delete", { $ctx: 'Button: delete this event so no app shows it any more; can be restored under "Deleted"' })}
        </button>
        <button type="button" className="cu-b ghost" onClick={shut}>
          {t("Cancel")}
        </button>
      </div>
      <p className="cu-sheet-meta">{t("Sent to this city and the hosts")}</p>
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
      <a className="cu-map-go" href={href} target="_blank" rel="noopener noreferrer" onClick={close}>
        <span className={`cu-map-mark ${cls}`}>{mark}</span>
        <span className="cu-map-t">
          <b>{title}</b>
          {sub ? <span>{sub}</span> : null}
        </span>
        {OUT}
      </a>
    </li>
  );
  return (
    <Paper k={k} close={close} title={name}>
      <ul className="cu-map-pick">
        {osm ? row(osm.href, "OSM", "osm", "OpenStreetMap", t("Open-source map")) : null}
        {g ? row(g.href, "G", "g", t("Google Maps"), "") : null}
        <li>
          <button type="button" className="cu-map-go" onClick={() => void copy()}>
            <span className="cu-map-mark">{COPY}</span>
            <span className="cu-map-t">
              <b>{t("Copy Location")}</b>
            </span>
          </button>
        </li>
      </ul>
    </Paper>
  );
}
