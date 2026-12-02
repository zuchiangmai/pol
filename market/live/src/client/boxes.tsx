import { recordCodeMap, recordSlug } from "@pol/app-kit";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronRight } from "lucide-react";
import { type FormEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { type LiveEvent, type Room, SAY_MAX } from "../model.ts";
import type { LiveProps } from "./face.ts";
import { after, moderates, over } from "./lib/ev.ts";
import { Mini, SeatsSvg } from "./parts.tsx";
import "./live.css";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

export function LiveSays({ sub, useLive, useNow, useCity, seed, hide, toast, t }: LiveProps): ReactNode {
  const id = sub ?? "";
  const e = useLive((l) => l.events.get(id));
  const room = useLive((l) => l.rooms.get(id));
  const me = useLive((l) => l.me);
  const ended = useNow((n) => (e ? over(e, n) : false));
  const closed = useCity((c) => c.closed !== undefined);
  const field = useRef<HTMLInputElement>(null);
  const shown = e !== undefined && !!e.live && room !== undefined && moderates(e, me) && !ended;
  const mine = shown ? room.open.filter((x) => moderates(e, x.by)).sort((a, b) => a.at - b.at) : [];
  const add = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    const input = field.current;
    const text = input?.value ?? "";
    if (!e || !input || !text.trim()) return;
    input.value = "";
    try {
      await seed(e.id, text);
    } catch (x) {
      input.value = text;
      toast(said(x), true);
    }
  };
  const drop = (thought: string) => (): void => {
    if (e) void hide(e.id, thought).catch((x: unknown) => toast(said(x), true));
  };
  return (
    <div>
      <div className="lv-seeds" hidden={!shown}>
        <div className="lv-seeds-h">
          <h4 className="ev-sec">{t("想法", { $ctx: "活动页上一格的标题：主办会前写好的几条想法" })}</h4>
          <span data-n="">{mine.length ? String(mine.length) : ""}</span>
        </div>
        <ol data-list="">
          {mine.map((x) => (
            <li key={x.id}>
              <span>{x.text}</span>
              {closed ? null : (
                <button type="button" aria-label={t("移除此条")} data-drop={x.id} onClick={drop(x.id)}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ol>
        {closed ? (
          <p className="lv-sheet-meta">{t("这座城已关闭，不能再写想法。")}</p>
        ) : (
          <form data-add="" onSubmit={add}>
            <input
              ref={field}
              className="field"
              maxLength={SAY_MAX}
              placeholder={t("添加")}
              aria-label={t("添加想法")}
              autoComplete="off"
            />
          </form>
        )}
      </div>
    </div>
  );
}

export function LiveRecap(props: LiveProps): ReactNode {
  const { sub, useLive, useNow, useCity, t } = props;
  const id = sub ?? "";
  const events = useLive((l) => l.events);
  const codes = useMemo(() => recordCodeMap(events.keys()), [events]);
  const e = events.get(id);
  const room = useLive((l) => l.rooms.get(id));
  const me = useLive((l) => l.me);
  const shown = useNow((n) => (e ? after(e, n) : false));
  const closed = useCity((c) => c.closed !== undefined);
  const [sealing, setSealing] = useState(false);
  if (!e?.live || !room || !shown || !room.open.length) return <div />;
  const { placed, agree, report } = room;
  return (
    <div>
      <section className="lv-recap lv-fill">
        <h4 className="ev-sec">{t("现场")}</h4>
        <a className="lv-recap-c" href={`/live/${recordSlug(e.id, e.title, codes)}/all`}>
          <span className="lv-recap-st">
            <SeatsSvg placed={placed} />
          </span>
          <span className="lv-recap-t">
            <b>{t("{n} 条想法", { n: room.open.length })}</b>
            <span>{t("{n} 人", { n: placed.total })}</span>
          </span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </a>
        {agree ? (
          <div className="lv-recap-agree">
            <span className="lv-lab">{t("共识")}</span>
            <div className="lv-slip">
              <p dir="auto">{agree.text}</p>
            </div>
          </div>
        ) : null}
        {moderates(e, me) && closed ? (
          <p className="lv-sheet-meta">{t("这座城已关闭，不能再收入档案馆。")}</p>
        ) : moderates(e, me) ? (
          <div className="lv-recap-row">
            <button type="button" className="btn" data-collect="" onClick={() => setSealing(true)}>
              {report ? t("更新报告") : t("收入档案馆")}
            </button>
            {report ? <span className="lv-sheet-meta">{t("已收入档案馆")}</span> : null}
          </div>
        ) : null}
      </section>
      {sealing && !closed ? <SealSheet {...props} e={e} room={room} close={() => setSealing(false)} /> : null}
    </div>
  );
}

function SealSheet({
  e,
  room,
  useLive,
  close,
  seal,
  draftAbout,
  toast,
  t,
}: LiveProps & { readonly e: LiveEvent; readonly room: Room; readonly close: () => void }): ReactNode {
  const ai = useLive((l) => l.ai);
  const [title, setTitle] = useState(room.report?.title || t("现场讨论"));
  const [about, setAbout] = useState(room.report?.about || "");
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [err, setErr] = useState("");

  const fillAbout = async (): Promise<void> => {
    if (drafting || busy) return;
    setDrafting(true);
    setErr("");
    try {
      const next = await draftAbout(e.id);
      if (next) setAbout(next);
    } catch (x) {
      setErr(said(x));
    } finally {
      setDrafting(false);
    }
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErr(t("请填写标题"));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await seal(e.id, { title: cleanTitle, about: about.trim() });
      close();
      toast(t("已收入档案馆"));
    } catch (x) {
      setErr(said(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("收入档案馆")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
    >
      <p className="lv-sheet-lead">
        {t("将本场 {people} 人、{says} 条公开想法整理为一份现场档案，归入本场活动。", {
          people: room.placed.total,
          says: room.open.length,
        })}
      </p>
      <div className="lv-seal-fields">
        <label className="lv-seal-field">
          <span>{t("标题")}</span>
          <input
            type="text"
            className="field"
            maxLength={120}
            value={title}
            onChange={(ev) => setTitle(ev.target.value)}
            autoComplete="off"
          />
        </label>
        <div className="lv-seal-field">
          <div className="lv-seal-label-row">
            <label htmlFor="lv-seal-about">{t("说明（选填）")}</label>
            {ai ? (
              <button type="button" className="lv-seal-ai" disabled={drafting || busy} onClick={() => void fillAbout()}>
                {drafting ? t("正在生成…") : t("自动拟一句")}
              </button>
            ) : null}
          </div>
          <textarea
            id="lv-seal-about"
            className="field"
            rows={3}
            maxLength={400}
            value={about}
            onChange={(ev) => setAbout(ev.target.value)}
          />
        </div>
      </div>
      <div className="lv-sheet-acts">
        <button type="button" className="lv-sheet-btn primary" disabled={busy} onClick={() => void submit()}>
          {busy ? t("正在保存…") : t("收入档案馆")}
        </button>
        <button type="button" className="lv-sheet-btn" onClick={close}>
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}

export function LiveReview({ sub, useLive, t }: LiveProps): ReactNode {
  const id = sub ?? "";
  const events = useLive((l) => l.events);
  const codes = useMemo(() => recordCodeMap(events.keys()), [events]);
  const e = events.get(id);
  const room = useLive((l) => l.rooms.get(id));
  if (!e || !room?.open.length) return null;
  const { view, placed, agree } = room;
  return (
    <div className="lv-fill lv-cu">
      <dl className="cu-dl">
        <dt>{t("现场")}</dt>
        <dd>
          <a className="lv-cu-a" href={`/live/${recordSlug(e.id, e.title, codes)}/all`}>
            {view ? <Mini placed={placed} /> : null}
            <span>{t("{n} 条想法，{k} 人", { n: room.open.length, k: placed.total })}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        </dd>
        {agree ? (
          <>
            <dt>{t("共识")}</dt>
            <dd className="lv-cu-agree" dir="auto">
              {agree.text}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
