/* 设置's 服务 section (pol; zumind 0122, 0128): which source provides each service an app needs, and each source on
   its own card with the API keys it may use. It fills V0.2's place hall.section where V0.2's 连接 stood; its api
   comes from packages/app-services. A secret is never read back: its card says only whether it is set and where it
   may go. Importing a .env is for the few who keep one, so it sits under ⋯. Words after Apple's settings. */
import type { ServiceRow, ServiceSource, ServicesApi, SourceCard, SourceKey } from "@pol/app-kit/views/services";
import { type CSSProperties, useEffect, useReducer, useState } from "react";
import type { ViewOs } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";
import "./services.css";

const t = domain("pol-services");

interface Owner {
  readonly section?: string;
  readonly place?: string;
  readonly home?: string;
}

type Props = { readonly os: ViewOs; readonly api: ServicesApi } & Owner;

/** The services pol's hosts and devices offer, said as people say them; another keeps its own name. */
const named = (name: string): string =>
  ({
    ai: "AI",
    stt: t("语音转写"),
    link: t("链接预览"),
    geo: t("地点"),
    feed: t("播客订阅"),
    sola: "Social Layer",
  })[name] ?? name;

export function ServicesSection({ os, api, section, place, home = "/settings/hall" }: Props) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => api.watch(bump), [api]);
  const list = api.list();
  const missing = list.filter((s) => s.active === undefined).length;
  if (place === "nav") {
    const on = section === "services";
    return (
      <a className={`hl-item${on ? " on" : ""}`} href={`${home}/services`} aria-current={on ? "page" : undefined}>
        <i className="hl-ico" style={{ "--k": "#1F6F6B" } as CSSProperties}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
  return <Pane os={os} api={api} list={list} />;
}

function Pane({ os, api, list }: { os: ViewOs; api: ServicesApi; list: readonly ServiceRow[] }) {
  const city = os.city.now()?.name ?? "";
  const [more, setMore] = useState(false);
  const cards = api.cards();
  const loose = api.loose();
  return (
    <div className="sv">
      <p className="sv-lead">{t("为应用选择服务来源。未选择的，使用 {city} 的。", { city })}</p>

      <h3 className="hl-sub">{t("服务")}</h3>
      {list.length ? (
        <ul className="plain set hl-rows">
          {list.map((row) => (
            <Service key={row.name} row={row} api={api} city={city} />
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
      {more ? <Import api={api} /> : null}
      <div className="sv-cards">
        {cards.map((card) => (
          <Card key={card.source.id} card={card} api={api} city={city} />
        ))}
        {loose.length ? <Loose keys={loose} api={api} /> : null}
      </div>
    </div>
  );
}

/** A source as people say it: the city's host is the city (its label is the host's address), others keep their label. */
const sourceName = (s: ServiceSource, city: string): string => (s.kind === "city" && city ? city : s.label);

function Service({ row, api, city }: { row: ServiceRow; api: ServicesApi; city: string }) {
  const active = row.sources.find((s) => s.id === row.active);
  return (
    <li className="sv-row">
      <span className="grow">
        <b>{named(row.name)}</b>
        {active ? null : <span className="sv-bad">{t("没有来源，用到它的应用用不了")}</span>}
      </span>
      <select
        className="sv-pick"
        aria-label={t("{service} 的来源", { service: named(row.name) })}
        value={row.chosen ?? ""}
        onChange={(e) => api.choose(row.name, e.target.value === "" ? undefined : e.target.value)}
      >
        <option value="">{active && row.chosen === undefined ? t("自动（{source}）", { source: sourceName(active, city) }) : t("自动")}</option>
        {row.sources.map((s) => (
          <option key={s.id} value={s.id}>
            {sourceName(s, city)}
          </option>
        ))}
      </select>
    </li>
  );
}

function Card({ card, api, city }: { card: SourceCard; api: ServicesApi; city: string }) {
  const kind = card.source.kind === "city" ? t("城提供") : card.source.kind === "local" ? t("本机") : t("应用");
  return (
    <section className="sv-card">
      <header>
        <b className="grow">{sourceName(card.source, city)}</b>
        <span className="meta">{kind}</span>
      </header>
      <p className="meta">{card.services.map(named).join("、")}</p>
      {card.keys.map((key) => (
        <Key key={key.name} k={key} api={api} />
      ))}
    </section>
  );
}

function Loose({ keys, api }: { keys: readonly SourceKey[]; api: ServicesApi }) {
  return (
    <section className="sv-card">
      <header>
        <b className="grow">{t("其他密钥")}</b>
      </header>
      <p className="meta">{t("还没有来源用它们。")}</p>
      {keys.map((key) => (
        <Key key={key.name} k={key} api={api} />
      ))}
    </section>
  );
}

function Key({ k, api }: { k: SourceKey; api: ServicesApi }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const where = k.hosts.length ? t("只发往 {hosts}", { hosts: k.hosts.join("、") }) : t("不发往任何网址");
  if (editing) {
    return (
      <form
        className="sv-key sv-edit"
        onSubmit={(e) => {
          e.preventDefault();
          api.setKey(k.name, value);
          setValue("");
          setEditing(false);
        }}
      >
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

function Import({ api }: { api: ServicesApi }) {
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
            setTook(api.importEnv(text));
            setText("");
          }}
        >
          {t("导入")}
        </button>
      </span>
    </div>
  );
}
