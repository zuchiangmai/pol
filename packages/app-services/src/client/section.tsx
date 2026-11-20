// 设置's 服务 section (pol; zumind 0122, 0128): which source provides each
// service an app needs, and each source on its own card with the API keys it
// may use. It is drawn twice in 设置's place hall.section: its row in the
// side list (place "nav"), which says whether anything is missing, and the
// section itself (place "pane", when the section shown is "services"). A
// secret is never read back: its card says only whether it is set and where
// it may go. Importing a .env is for the few who keep one, so it sits under
// ⋯. Words after Apple's settings.
//
// Every component here is given props and nothing else: the table as a hook
// (useServices), the city's name from the standard kit (useCity), the three
// actions, and `t` for pol's words of this section (pol-services).

import type { MainProps, Source } from "@pol/ui";
import { type CSSProperties, type FormEvent, type ReactNode, useState } from "react";
import type { ServiceRow, ServiceSource, Services, ServicesModel, SourceCard, SourceKey } from "../model.ts";
import "./services.css";

/** What the section's registration hands it (index.ts): the table, and the three actions. */
export interface ServicesFace {
  readonly hooks: { readonly services: Source<Services> };
  readonly choose: ServicesModel["choose"];
  readonly setKey: ServicesModel["setKey"];
  readonly importEnv: ServicesModel["importEnv"];
}

/**
 * What 设置 gives each section it draws in hall.section (packages/ui/src/views/hall/view.jsx): the section shown
 * ("me" for 身份, "services" for this one…), where it is drawn ("nav", the side list; "pane", the section), the part
 * of the address inside the section, and where 设置 is. The type is 设置's to declare; until 设置 declares it
 * (P3), it is written here as 设置 gives it, and only read.
 */
export interface HallSectionOwner {
  readonly section: string;
  readonly place: string;
  readonly sub?: string;
  readonly home?: string;
}

/** What the section is given: the standard kit, its face's hooks and actions, `t`, and 设置's owner props. */
export type ServicesProps = Omit<MainProps<ServicesFace, "pol-services">, "sub"> & HallSectionOwner;
type T = ServicesProps["t"];
type UseServices = ServicesProps["useServices"];
type Actions = Pick<ServicesProps, "choose" | "setKey" | "importEnv">;

/** The services pol's hosts and devices offer, said as people say them; another keeps its own name. */
const named = (name: string, t: T): string =>
  ({
    ai: "AI",
    stt: t("语音转写"),
    link: t("链接预览"),
    geo: t("地点"),
    feed: t("播客订阅"),
    sola: "Social Layer",
  })[name] ?? name;

export function ServicesSection({
  useServices,
  useCity,
  choose,
  setKey,
  importEnv,
  t,
  section,
  place,
  home = "/settings/hall",
}: ServicesProps): ReactNode {
  const list = useServices((s) => s.rows);
  const missing = list.filter((s) => s.active === undefined).length;
  if (place === "nav") {
    const on = section === "services";
    return (
      <a className={`hl-item${on ? " on" : ""}`} href={`${home}/services`} aria-current={on ? "page" : undefined}>
        <i className="hl-ico" style={{ "--k": "#1F6F6B" } as CSSProperties}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5" />
          </svg>
        </i>
        <span className="grow">{t("服务")}</span>
        <span className="hl-peek">{missing ? t("{n} 项不可用", { n: missing }) : list.length ? t("一切正常") : ""}</span>
        <i className="hl-go">›</i>
      </a>
    );
  }
  if (place !== "pane" || section !== "services") return null;
  return <Pane list={list} useServices={useServices} useCity={useCity} choose={choose} setKey={setKey} importEnv={importEnv} t={t} />;
}

function Pane({
  list,
  useServices,
  useCity,
  choose,
  setKey,
  importEnv,
  t,
}: Actions & {
  readonly list: readonly ServiceRow[];
  readonly useServices: UseServices;
  readonly useCity: ServicesProps["useCity"];
  readonly t: T;
}): ReactNode {
  // The page is in no city when the city's DID is empty: then there is no name to say.
  const city = useCity((c) => (c.did ? c.name : ""));
  const cards = useServices((s) => s.cards);
  const loose = useServices((s) => s.loose);
  const [more, setMore] = useState(false);
  return (
    <div className="sv">
      <p className="sv-lead">{t("为应用选择服务来源。未选择的，使用 {city} 的。", { city })}</p>

      <h3 className="hl-sub">{t("服务")}</h3>
      {list.length ? (
        <ul className="plain set hl-rows">
          {list.map((row) => (
            <Service key={row.name} row={row} choose={choose} city={city} t={t} />
          ))}
        </ul>
      ) : (
        <p className="hl-foot">{t("还没有服务。")}</p>
      )}

      <h3 className="hl-sub sv-head">
        <span className="grow">{t("来源")}</span>
        <button type="button" className="sv-more" aria-label={t("导入 .env")} aria-expanded={more} onClick={() => setMore(!more)}>
          ⋯
        </button>
      </h3>
      {more ? <Import importEnv={importEnv} t={t} /> : null}
      <div className="sv-cards">
        {cards.map((card) => (
          <Card key={card.source.id} card={card} setKey={setKey} city={city} t={t} />
        ))}
        {loose.length ? <Loose keys={loose} setKey={setKey} t={t} /> : null}
      </div>
    </div>
  );
}

/** A source as people say it: the city's host is the city (its label is the host's address), others keep their label. */
const sourceName = (s: ServiceSource, city: string): string => (s.kind === "city" && city ? city : s.label);

function Service({ row, choose, city, t }: Pick<Actions, "choose"> & { readonly row: ServiceRow; readonly city: string; readonly t: T }) {
  const active = row.sources.find((s) => s.id === row.active);
  return (
    <li className="sv-row">
      <span className="grow">
        <b>{named(row.name, t)}</b>
        {active ? null : <span className="sv-bad">{t("没有来源，用到它的应用用不了")}</span>}
      </span>
      <select
        className="sv-pick"
        aria-label={t("{service} 的来源", { service: named(row.name, t) })}
        value={row.chosen ?? ""}
        onChange={(e) => void choose(row.name, e.target.value === "" ? undefined : e.target.value)}
      >
        <option value="">
          {active && row.chosen === undefined ? t("自动（{source}）", { source: sourceName(active, city) }) : t("自动")}
        </option>
        {row.sources.map((s) => (
          <option key={s.id} value={s.id}>
            {sourceName(s, city)}
          </option>
        ))}
      </select>
    </li>
  );
}

function Card({ card, setKey, city, t }: Pick<Actions, "setKey"> & { readonly card: SourceCard; readonly city: string; readonly t: T }) {
  const kind = card.source.kind === "city" ? t("城提供") : card.source.kind === "local" ? t("本机") : t("应用");
  return (
    <section className="sv-card">
      <header>
        <b className="grow">{sourceName(card.source, city)}</b>
        <span className="meta">{kind}</span>
      </header>
      <p className="meta">{card.services.map((s) => named(s, t)).join("、")}</p>
      {card.keys.map((key) => (
        <Key key={key.name} k={key} setKey={setKey} t={t} />
      ))}
    </section>
  );
}

function Loose({ keys, setKey, t }: Pick<Actions, "setKey"> & { readonly keys: readonly SourceKey[]; readonly t: T }) {
  return (
    <section className="sv-card">
      <header>
        <b className="grow">{t("其他密钥")}</b>
      </header>
      <p className="meta">{t("还没有来源用它们。")}</p>
      {keys.map((key) => (
        <Key key={key.name} k={key} setKey={setKey} t={t} />
      ))}
    </section>
  );
}

function Key({ k, setKey, t }: Pick<Actions, "setKey"> & { readonly k: SourceKey; readonly t: T }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const where = k.hosts.length ? t("只发往 {hosts}", { hosts: k.hosts.join("、") }) : t("不发往任何网址");
  if (editing) {
    const save = (e: FormEvent): void => {
      e.preventDefault();
      void setKey(k.name, value);
      setValue("");
      setEditing(false);
    };
    return (
      <form className="sv-key sv-edit" onSubmit={save}>
        <code>{k.name}</code>
        <input
          className="field"
          type={k.secret ? "password" : "text"}
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={k.name}
        />
        <span className="sv-acts">
          <button type="button" className="link" onClick={() => setEditing(false)}>
            {t("取消")}
          </button>
          <button type="submit" className="link">
            {t("保存")}
          </button>
        </span>
      </form>
    );
  }
  return (
    <div className="sv-key">
      <code>{k.name}</code>
      <span className="meta">{k.secret ? (k.set ? t("已设置") : t("未设置")) : (k.value ?? t("未设置"))}</span>
      <button type="button" className="link" onClick={() => setEditing(true)}>
        {t("更改")}
      </button>
      {k.secret ? <span className="meta sv-where">{where}</span> : null}
    </div>
  );
}

function Import({ importEnv, t }: Pick<Actions, "importEnv"> & { readonly t: T }) {
  const [text, setText] = useState("");
  const [took, setTook] = useState<number | undefined>(undefined);
  return (
    <div className="sv-import">
      <textarea className="field" rows={4} placeholder={t("粘贴 .env 文件的内容")} value={text} onChange={(e) => setText(e.target.value)} />
      <span className="sv-acts">
        {took === undefined ? null : <span className="meta">{t("导入了 {n} 个变量", { n: took })}</span>}
        <button
          type="button"
          className="btn"
          onClick={() => {
            void importEnv(text).then(setTook);
            setText("");
          }}
        >
          {t("导入")}
        </button>
      </span>
    </div>
  );
}
