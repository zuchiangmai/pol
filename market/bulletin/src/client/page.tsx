import { type ActionOutcome, recordCodeMap, recordSlug } from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Unsent } from "@pol/ui-kit/unsent";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { PostNoticeOutput, TakeDownNoticeOutput } from "../commands.ts";
import { type Board, type BoardCity, type BoardNotice, type BoardProgram, NOTICE_MAX } from "../model.ts";
import "./bulletin.css";
import type { BulletinStoreProps } from "./store.ts";
import { startsAt } from "./time.ts";

export interface BulletinFace {
  readonly hooks: { readonly board: Source<Board> };
  readonly post: (text: string) => Promise<ActionOutcome<PostNoticeOutput>>;
  readonly takeDown: (id: string) => Promise<ActionOutcome<TakeDownNoticeOutput>>;
}

export type BulletinProps = MainProps<BulletinFace, "bulletin"> & BulletinStoreProps;
type T = BulletinProps["t"];

export function BulletinPage({
  useBoard,
  useStore,
  actions,
  usePanelInfo,
  useCity,
  useApps,
  useName,
  renderFactorySlot,
  go,
  post,
  takeDown,
  toast,
  t,
}: BulletinProps): ReactNode {
  const city = useBoard((b) => b.city);
  const boardLoaded = useBoard((b) => b.loaded !== false);
  const ready = useCity((c) => c.loaded);
  const title = useApps((apps) => apps.find((a) => a.name === "bulletin")?.title ?? "bulletin");
  const plain = <PageBar title={title} picture={null} back={{ label: t("Home"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-heroes", color: "green" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame bb-frame">
      {bar}
      {line}
      <div className="bb">
        {city ? (
          <BoardPart
            city={city}
            usePanelInfo={usePanelInfo}
            useBoard={useBoard}
            useStore={useStore}
            actions={actions}
            useCity={useCity}
            useName={useName}
            post={post}
            takeDown={takeDown}
            toast={toast}
            t={t}
          />
        ) : ready && boardLoaded ? (
          <p className="bb-empty">{t("No cities yet")}</p>
        ) : (
          <main className="bb-main">
            <SectionSkeleton variant="cards" rows={2} label={title} />
          </main>
        )}
      </div>
    </div>
  );
}

type Parts = Pick<
  BulletinProps,
  "usePanelInfo" | "useBoard" | "useStore" | "actions" | "useCity" | "useName" | "post" | "takeDown" | "toast" | "t"
>;

function BoardPart({
  city,
  usePanelInfo,
  useBoard,
  useStore,
  actions,
  useCity,
  useName,
  post,
  takeDown,
  toast,
  t,
}: Parts & { readonly city: BoardCity }): ReactNode {
  const search = usePanelInfo((panel) => panel.search);
  const move = usePanelInfo((panel) => panel.move);
  const notice = new URLSearchParams(search).get("notice");
  const day = useBoard((b) => b.today);
  const evCodes = useMemo(() => recordCodeMap(day.events.map((e) => e.id)), [day.events]);
  const list = useBoard((b) => b.notices);
  const cityId = useBoard((b) => b.city?.id);
  const closed = useCity((c) => c.closed !== undefined);
  const can = useBoard((b) => b.can) && !closed;
  const progs = useBoard((b) => b.programs);
  const residents = useBoard((b) => b.residents);
  return (
    <main className="bb-main">
      <section className="bb-head">
        <div className="bb-stats">
          <Stat n={residents} label={t("Residents")} />
          {day.joined ? <Stat n={day.joined} label={t("Joined Today")} /> : null}
          {day.posted ? <Stat n={day.posted} label={t("Today’s Notices")} /> : null}
        </div>
        <div className="bb-today">
          <h2>
            {t("Today’s Events")}
            <span>{fmt.dateTime(day.from, { month: "long", day: "numeric", weekday: "short" })}</span>
          </h2>
          {day.events.length ? (
            <ul className="bb-evs">
              {day.events.map((e) => (
                <li key={e.id}>
                  <a href={`/events/${recordSlug(e.id, e.title, evCodes)}`}>
                    <time>{e.start < day.from ? t("Happening now") : startsAt(e.start, e.tz)}</time>
                    <span dir="auto">{e.title || t("Untitled event")}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="bb-quiet">{t("No events today")}</p>
          )}
        </div>
      </section>
      {progs.length ? <Programs city={city} progs={progs} closed={closed} t={t} /> : null}
      {can ? <Compose useStore={useStore} actions={actions} post={post} toast={toast} t={t} /> : null}
      <section className="bb-notes" aria-label={t("Notices")}>
        {list.length ? (
          list.map((r) => (
            <Note
              key={r.id}
              target={notice === r.id ? move : undefined}
              r={r}
              can={can && r.by !== cityId}
              useName={useName}
              takeDown={takeDown}
              toast={toast}
              t={t}
            />
          ))
        ) : (
          <p className="bb-empty">{t("No notices yet")}</p>
        )}
      </section>
    </main>
  );
}

function Programs({
  city,
  progs,
  closed,
  t,
}: {
  readonly city: BoardCity;
  readonly progs: readonly BoardProgram[];
  readonly closed: boolean;
  readonly t: T;
}): ReactNode {
  return (
    <section className="bb-public">
      <h2>{t("Residency Programs")}</h2>
      {progs.map((p) =>
        closed ? (
          <div key={p.id} className="bb-prog">
            <b dir="auto">{p.title}</b>
            <span>{factsOf(p, t)}</span>
          </div>
        ) : (
          <a key={p.id} className="bb-prog" href={`/passport/apply/${city.id}/${p.id}`}>
            <b dir="auto">{p.title}</b>
            <span>{factsOf(p, t)}</span>
          </a>
        ),
      )}
    </section>
  );
}

const factsOf = (p: BoardProgram, t: T): string =>
  [
    p.from && p.to ? fmt.dateRange(p.from, p.to) : p.from ? fmt.date(p.from) : "",
    p.until ? t("Apply by {date}", { date: fmt.date(p.until) }) : "",
    p.seats ? t("{n} places left", { n: p.seats }) : "",
  ]
    .filter(Boolean)
    .join(" · ");

function Stat({ n, label }: { readonly n: number; readonly label: string }): ReactNode {
  return (
    <div className="bb-stat">
      <b>{fmt.number(n)}</b>
      <span>{label}</span>
    </div>
  );
}

function Compose({ useStore, actions, post, toast, t }: Pick<Parts, "useStore" | "actions" | "post" | "toast" | "t">): ReactNode {
  const text = useStore((s) => s.draft);
  const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    const res = await post(text);
    if (res.ok) actions.setDraft("");
    else toast(res.error.messageKey, true);
    setBusy(false);
  };
  return (
    <form className="bb-compose" onSubmit={go}>
      <textarea
        value={text}
        onChange={(e) => actions.setDraft(e.target.value)}
        maxLength={NOTICE_MAX}
        rows={3}
        dir="auto"
        placeholder={t("Notice text")}
        aria-label={t("Notices")}
      />
      <div className="bb-send">
        <span>{t("Visible to everyone")}</span>
        <button type="submit" className="bb-post" disabled={!text.trim() || busy}>
          {t("Post")}
        </button>
      </div>
    </form>
  );
}

function Note({
  target,
  r,
  can,
  useName,
  takeDown,
  toast,
  t,
}: Pick<Parts, "useName" | "takeDown" | "toast" | "t"> & {
  readonly r: BoardNotice;
  readonly can: boolean;
  readonly target: number | undefined;
}): ReactNode {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (target !== undefined) ref.current?.scrollIntoView?.({ block: "center" });
  }, [target]);
  const [asking, setAsking] = useState(false);
  const name = useName(r.by);
  const off = async (): Promise<void> => {
    const res = await takeDown(r.id);
    if (!res.ok) toast(res.error.messageKey, true);
    setAsking(false);
  };
  return (
    <article ref={ref} className="bb-note" aria-current={target !== undefined ? "true" : undefined}>
      <p dir="auto">{r.body.text}</p>
      <footer>
        <span>
          {name} · {fmt.stamp(r.at)}
        </span>
        <Unsent pending={r.pending} />
        {can && !r.archived && !asking ? (
          <button type="button" className="bb-off" onClick={() => setAsking(true)}>
            {t("Withdraw")}
          </button>
        ) : null}
      </footer>
      {asking ? (
        <div className="bb-ask" role="alertdialog" aria-label={t("Withdraw this notice?")}>
          <span>{t("Withdraw this notice?")}</span>
          <button type="button" className="bb-off" data-yes onClick={off}>
            {t("Withdraw")}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            {t("Cancel")}
          </button>
        </div>
      ) : null}
    </article>
  );
}
