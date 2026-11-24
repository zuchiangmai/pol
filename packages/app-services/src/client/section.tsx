// 设置's 服务 section (pol; zumind 0122, 0128): at a glance whether every
// service apps need is available and who provides it; each service with a
// plain description and a @pol/ui-kit Select only when there is actually more
// than one source to choose from (or a broken choice to clear); device-side
// sources and keys in full-width cards with edit and delete in a Sheet; and
// importing .env as a dedicated setting row opening a Sheet.
//
// Every component here is given props and nothing else: the table as a hook
// (useServices), the city's name and toast from the standard kit, the four
// actions, and `t` for pol's words of this section (pol-services).

import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ChangeEvent, type CSSProperties, type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import type {
  ServiceRow,
  ServiceSource,
  Services,
  ServicesModel,
  SocialAccountState,
  SocialAuthStart,
  SocialLoginInput,
  SocialPlatform,
  SourceCard,
  SourceKey,
  SourceKind,
} from "../model.ts";
import "./services.css";

/** What the section's registration hands it (index.ts): the table, and the actions. */
export interface ServicesFace {
  readonly hooks: { readonly services: Source<Services> };
  readonly choose: ServicesModel["choose"];
  readonly setKey: ServicesModel["setKey"];
  readonly deleteKey: ServicesModel["deleteKey"];
  readonly importEnv: ServicesModel["importEnv"];
  readonly socialAuth?: (platform: SocialPlatform, redirectUri?: string) => Promise<SocialAuthStart>;
  readonly socialLogin?: (platform: SocialPlatform, input: SocialLoginInput) => Promise<void>;
  readonly socialLogout?: (platform: SocialPlatform) => Promise<void>;
  readonly openExternal?: (url: string) => void;
}

/**
 * What 设置 gives each section it draws in hall.section (packages/app-hall/src/client/page.tsx): the section shown
 * ("me" for 身份, "services" for this one…), where it is drawn ("nav", the side list; "pane", the section), the part
 * of the address inside the section, and where 设置 is. 设置 declares it (`HallSectionOwner`,
 * packages/app-hall/src/model.ts); it is written here as 设置 gives it, and only read.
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
type Actions = Pick<
  ServicesProps,
  "choose" | "setKey" | "deleteKey" | "importEnv" | "socialAuth" | "socialLogin" | "socialLogout" | "openExternal"
>;

/** Sentinel value for Radix Select when no explicit source is chosen (follows the default). */
const AUTO = "__pol_auto__";

/** Order for known services: core AI & media first, then web & sync helpers. */
const ORDER: Readonly<Record<string, number>> = {
  ai: 1,
  stt: 2,
  art: 3,
  link: 4,
  shot: 5,
  geo: 6,
  feed: 7,
  sola: 8,
  bsky: 9,
  farcaster: 10,
  x: 11,
  ins: 12,
};

/** The services pol's hosts and devices offer, said as people say them; another keeps its own name. */
const named = (name: string, t: T): string =>
  ({
    ai: "AI",
    stt: t("语音转写"),
    art: t("纪念章绘制"),
    link: t("链接预览"),
    shot: t("网页截图"),
    geo: t("地点"),
    sola: "Social Layer",
    bsky: "Bluesky",
    farcaster: "Farcaster",
    x: "X",
    ins: "Instagram",
  })[name] ?? name;

/** One-line plain description of what each built-in service does for apps. */
const describe = (name: string, t: T): string =>
  ({
    ai: t("观点归纳、翻译与内容整理"),
    stt: t("活动录音转文字"),
    art: t("绘制活动纪念章与相关搜索"),
    link: t("读取外部网页标题、摘要和题图"),
    shot: t("为个人网站和链接生成预览截图"),
    geo: t("搜索活动地点与坐标"),
    feed: t("拉取播客节目的订阅源"),
    sola: t("从 Social Layer 同步活动"),
    bsky: t("连接 Bluesky 账号发帖、排期与回复"),
    farcaster: t("连接 Farcaster 账号发 Cast、选频道与回复"),
    x: t("连接 X 账号发连帖、排期与回复"),
    ins: t("连接 Instagram 专业号发轮播图与管理评论"),
  })[name] ?? "";

const kindLabel = (kind: SourceKind, t: T): string => (kind === "city" ? t("城提供") : kind === "local" ? t("本机") : t("应用"));

/** A source as people say it: the city's host is the city (its label is the host's address), others keep their label. */
const sourceName = (s: ServiceSource, city: string): string => (s.kind === "city" && city ? city : s.label);

/** Whether a row is currently served by a non-city source (local or app). */
const isNonCity = (row: ServiceRow): boolean => {
  const active = row.sources.find((s) => s.id === row.active);
  return active !== undefined && active.kind !== "city";
};

/** Rank a row for display: unavailable first, customized/local next, then known semantic order. */
const rankOf = (row: ServiceRow): number => {
  if (row.active === undefined) return 0;
  if (isNonCity(row)) return 1;
  return 2;
};

const sortedRows = (rows: readonly ServiceRow[]): readonly ServiceRow[] =>
  [...rows].sort((a, b) => {
    const r = rankOf(a) - rankOf(b);
    if (r !== 0) return r;
    const o = (ORDER[a.name] ?? 99) - (ORDER[b.name] ?? 99);
    return o !== 0 ? o : a.name.localeCompare(b.name);
  });

export function ServicesSection({
  useServices,
  useCity,
  toast,
  choose,
  setKey,
  deleteKey,
  importEnv,
  socialAuth,
  socialLogin,
  socialLogout,
  openExternal,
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
  return (
    <Pane
      list={list}
      useServices={useServices}
      useCity={useCity}
      toast={toast}
      choose={choose}
      setKey={setKey}
      deleteKey={deleteKey}
      importEnv={importEnv}
      {...(socialAuth ? { socialAuth } : {})}
      {...(socialLogin ? { socialLogin } : {})}
      {...(socialLogout ? { socialLogout } : {})}
      {...(openExternal ? { openExternal } : {})}
      t={t}
    />
  );
}

function Pane({
  list,
  useServices,
  useCity,
  toast,
  choose,
  setKey,
  deleteKey,
  importEnv,
  socialAuth,
  socialLogin,
  socialLogout,
  openExternal,
  t,
}: Actions & Pick<ServicesProps, "useServices" | "useCity" | "toast" | "t"> & { readonly list: readonly ServiceRow[] }): ReactNode {
  // The page is in no city when the city's DID is empty: then there is no name to say.
  const city = useCity((c) => (c.did ? c.name : ""));
  const resident = useCity((c) => !c.did || c.resident);
  const cards = useServices((s) => s.cards);
  const loose = useServices((s) => s.loose);
  const social = useServices((s) => s.social);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<SourceKey | undefined>(undefined);
  const [connecting, setConnecting] = useState<SocialPlatform | undefined>(undefined);
  const activeSocial = social?.find((item) => item.platform === connecting);

  const ordered = sortedRows(list);
  // Only show source cards that belong to local/app providers or actually hold keys.
  const managedCards = cards.filter((c) => c.source.kind !== "city" || c.keys.length > 0);
  const totalKeys = managedCards.reduce((n, c) => n + c.keys.length, 0) + loose.length;

  return (
    <div className="sv">
      {ordered.length ? (
        <>
          <Summary rows={ordered} city={city} resident={resident} t={t} />
          <h3 className="hl-sub">{t("应用服务")}</h3>
          <ul className="plain set hl-rows sv-list">
            {ordered.map((row) => (
              <Service key={row.name} row={row} choose={choose} city={city} t={t} />
            ))}
          </ul>
        </>
      ) : (
        <p className="hl-foot sv-empty">{t("还没有服务。")}</p>
      )}

      {social && social.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("社交平台账号")}</h3>
          <ul className="plain set hl-rows sv-social-list">
            {social.map((item) => (
              <SocialRow key={item.platform} item={item} onSelect={() => setConnecting(item.platform)} t={t} />
            ))}
          </ul>
        </>
      ) : null}

      <h3 className="hl-sub">{t("环境变量与密钥")}</h3>
      <ul className="plain set hl-rows sv-env-entry">
        <li className="sv-action-li">
          <button type="button" className="sv-action" onClick={() => setImportOpen(true)}>
            <span className="sv-row-main">
              <b>{t("导入环境变量")}</b>
              <span className="sv-desc">{t("粘贴 .env 内容或选择文件，批量写入本机密钥")}</span>
            </span>
            {totalKeys > 0 ? <span className="meta sv-count">{t("{n} 项", { n: totalKeys })}</span> : null}
            <i className="hl-go" aria-hidden="true">
              ›
            </i>
          </button>
        </li>
      </ul>

      {managedCards.length || loose.length ? (
        <div className="sv-stack">
          {managedCards.map((card) => (
            <Card key={card.source.id} card={card} city={city} onEdit={setEditing} t={t} />
          ))}
          {loose.length ? <Loose keys={loose} onEdit={setEditing} t={t} /> : null}
        </div>
      ) : null}

      <p className="hl-foot">{t("本机导入的密钥与变量仅保存在当前设备，不会同步到服务器。")}</p>

      <ImportSheet open={importOpen} onOpenChange={setImportOpen} importEnv={importEnv} toast={toast} t={t} />
      <KeySheet
        key={editing?.name ?? ""}
        target={editing}
        onClose={() => setEditing(undefined)}
        setKey={setKey}
        deleteKey={deleteKey}
        toast={toast}
        t={t}
      />
      <SocialSheet
        key={activeSocial?.platform ?? "social-none"}
        target={activeSocial}
        onClose={() => setConnecting(undefined)}
        {...(socialAuth ? { socialAuth } : {})}
        {...(socialLogin ? { socialLogin } : {})}
        {...(socialLogout ? { socialLogout } : {})}
        {...(openExternal ? { openExternal } : {})}
        toast={toast}
        t={t}
      />
    </div>
  );
}

function Summary({
  rows,
  city,
  resident,
  t,
}: {
  readonly rows: readonly ServiceRow[];
  readonly city: string;
  readonly resident: boolean;
  readonly t: T;
}): ReactNode {
  const missing = rows.filter((r) => r.active === undefined).length;
  const available = rows.length - missing;
  const custom = rows.filter(isNonCity).length;
  const headline =
    missing === 0
      ? t("全部 {n} 项服务正常", { n: rows.length })
      : available > 0
        ? t("{available} 项可用，{missing} 项不可用", { available, missing })
        : t("{n} 项不可用", { n: missing });
  const detail = !city
    ? t("未手动指定来源时，优先使用当前城邦提供的服务。")
    : !resident
      ? t("当前仅显示公开服务；成为 {city} 居民后可使用 AI、语音转写等更多服务。", { city })
      : custom > 0
        ? t("默认使用 {city} 提供的服务，其中 {n} 项使用其他来源。", { city, n: custom })
        : missing > 0
          ? t("可用服务由 {city} 提供；缺少来源的服务暂不可用。", { city })
          : t("当前均由 {city} 提供，应用可直接使用。", { city });
  return (
    <section className="sv-summary" aria-label={t("服务概览")}>
      <div className="sv-summary-head">
        <span className={`sv-dot ${missing > 0 ? "bad" : "ok"}`} aria-hidden="true" />
        <b>{headline}</b>
      </div>
      <p className="sv-summary-sub">{detail}</p>
    </section>
  );
}

function Service({ row, choose, city, t }: Pick<Actions, "choose"> & { readonly row: ServiceRow; readonly city: string; readonly t: T }) {
  const active = row.sources.find((s) => s.id === row.active);
  const defaultSource = row.sources.find((s) => s.kind === "city") ?? (row.sources.length === 1 ? row.sources[0] : undefined);
  const switchable = row.sources.length > 1 || (row.chosen !== undefined && !active && row.sources.length > 0);
  const custom = active !== undefined && active.kind !== "city";
  const info = describe(row.name, t);
  const title = named(row.name, t);

  let control: ReactNode;
  if (switchable) {
    const triggerLabel = active ? sourceName(active, city) : row.chosen !== undefined ? t("来源不可用") : t("跟随默认");
    control = (
      <Select value={row.chosen ?? AUTO} onValueChange={(v) => void choose(row.name, v === AUTO ? undefined : v)}>
        <SelectTrigger
          className={`sv-pick${custom ? " custom" : !active ? " bad" : ""}`}
          aria-label={t("{service} 的来源", { service: title })}
        >
          <SelectValue>{triggerLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem value={AUTO} hint={defaultSource ? t("当前使用 {source}", { source: sourceName(defaultSource, city) }) : undefined}>
            {t("跟随默认")}
          </SelectItem>
          <SelectSeparator />
          {row.sources.map((s) => (
            <SelectItem key={s.id} value={s.id} hint={kindLabel(s.kind, t)}>
              {sourceName(s, city)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (active) {
    control = <span className={`sv-source${custom ? " custom" : ""}`}>{sourceName(active, city)}</span>;
  } else {
    control = <span className="sv-status bad">{t("不可用")}</span>;
  }

  return (
    <li className="sv-row">
      <span className="sv-row-main">
        <b>{title}</b>
        {!active ? (
          <span className="sv-bad">
            {row.sources.length > 0 && row.chosen !== undefined ? t("已选来源不可用，请切换其他来源") : t("没有来源，用到它的应用用不了")}
          </span>
        ) : info ? (
          <span className="sv-desc">{info}</span>
        ) : null}
      </span>
      {control}
    </li>
  );
}

function Card({
  card,
  city,
  onEdit,
  t,
}: {
  readonly card: SourceCard;
  readonly city: string;
  readonly onEdit: (key: SourceKey) => void;
  readonly t: T;
}) {
  return (
    <section className="sv-card">
      <header className="sv-card-head">
        <div className="sv-card-title">
          <b>{sourceName(card.source, city)}</b>
          <span className="sv-badge">{kindLabel(card.source.kind, t)}</span>
        </div>
        {card.services.length ? (
          <ul className="sv-tags" aria-label={t("提供的服务")}>
            {card.services.map((s) => (
              <li key={s} className="sv-tag">
                {named(s, t)}
              </li>
            ))}
          </ul>
        ) : null}
      </header>
      {card.keys.length ? (
        <div className="sv-keys">
          {card.keys.map((k) => (
            <KeyRow key={k.name} k={k} onEdit={onEdit} t={t} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Loose({ keys, onEdit, t }: { readonly keys: readonly SourceKey[]; readonly onEdit: (key: SourceKey) => void; readonly t: T }) {
  return (
    <section className="sv-card">
      <header className="sv-card-head">
        <div className="sv-card-title">
          <b>{t("未使用的密钥")}</b>
        </div>
        <p className="sv-card-note">{t("还没有来源用它们。")}</p>
      </header>
      <div className="sv-keys">
        {keys.map((k) => (
          <KeyRow key={k.name} k={k} onEdit={onEdit} t={t} />
        ))}
      </div>
    </section>
  );
}

function KeyRow({ k, onEdit, t }: { readonly k: SourceKey; readonly onEdit: (key: SourceKey) => void; readonly t: T }) {
  const where = k.hosts.length ? t("只发往 {hosts}", { hosts: k.hosts.join("、") }) : t("不发往任何网址");
  return (
    <button type="button" className="sv-key" onClick={() => onEdit(k)}>
      <span className="sv-key-main">
        <code>{k.name}</code>
        {k.secret ? <span className={`sv-where${k.hosts.length === 0 ? " muted" : ""}`}>{where}</span> : null}
      </span>
      <span className={`sv-key-val${k.set ? "" : " unset"}`}>
        {k.secret ? (k.set ? t("已设置") : t("未设置")) : (k.value ?? t("未设置"))}
      </span>
      <i className="hl-go" aria-hidden="true">
        ›
      </i>
    </button>
  );
}

function ImportSheet({
  open,
  onOpenChange,
  importEnv,
  toast,
  t,
}: Pick<Actions, "importEnv"> &
  Pick<ServicesProps, "toast" | "t"> & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const close = (): void => {
    setErr("");
    onOpenChange(false);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const content = await file.text();
      setText(content);
      setErr("");
    } catch {
      setErr(t("无法读取这个文件"));
    }
  };

  const submit = async (): Promise<void> => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const taken = await importEnv(text);
      if (taken === 0) {
        setErr(t("没有识别到有效的环境变量，请按 KEY=VALUE 格式填写"));
        return;
      }
      setText("");
      onOpenChange(false);
      toast(t("导入了 {n} 个变量", { n: taken }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t("导入环境变量")}
      description={t("每行写一条 KEY=VALUE，支持 # 注释和 export 前缀。导入的密钥仅保存在这台设备上。")}
      closeLabel={t("关闭")}
      dismissOutside={!text.trim()}
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          <Button variant="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
            {t("选择文件")}
          </Button>
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={close}>
              {t("取消")}
            </Button>
            <Button variant="primary" disabled={!text.trim() || busy} onClick={() => void submit()}>
              {t("导入")}
            </Button>
          </div>
        </div>
      }
    >
      <input ref={fileRef} type="file" accept=".env,.txt,text/plain" className="sv-file" tabIndex={-1} onChange={(e) => void onFile(e)} />
      <Textarea
        label={t(".env 内容")}
        className="sv-mono"
        rows={6}
        placeholder={t("粘贴 .env 文件的内容")}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (err) setErr("");
        }}
      />
    </Sheet>
  );
}

function KeySheet({
  target,
  onClose,
  setKey,
  deleteKey,
  toast,
  t,
}: Pick<Actions, "setKey" | "deleteKey"> &
  Pick<ServicesProps, "toast" | "t"> & {
    readonly target: SourceKey | undefined;
    readonly onClose: () => void;
  }) {
  const [value, setValue] = useState(target && !target.secret ? (target.value ?? "") : "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  if (!target) return null;

  const where = target.hosts.length ? t("只发往 {hosts}", { hosts: target.hosts.join("、") }) : t("不发往任何网址");
  const status = target.secret ? (target.set ? t("已设置（内容不可回读）") : t("未设置")) : (target.value ?? t("未设置"));

  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || (target.secret && value === "")) return;
    setBusy(true);
    setErr("");
    try {
      await setKey(target.name, value);
      onClose();
      toast(t("已更新 {name}", { name: target.name }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await deleteKey(target.name);
      onClose();
      toast(t("已删除 {name}", { name: target.name }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={target.name}
      closeLabel={t("关闭")}
      className="sv-key-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>
            {confirmDelete ? t("再点一次确认删除") : t("删除")}
          </Button>
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("取消")}
            </Button>
            <Button variant="primary" type="submit" form={formId} disabled={busy || (target.secret && value === "")}>
              {t("保存")}
            </Button>
          </div>
        </div>
      }
    >
      <dl className="sv-meta-list">
        <div>
          <dt>{t("当前状态")}</dt>
          <dd>{status}</dd>
        </div>
        {target.secret ? (
          <div>
            <dt>{t("发送范围")}</dt>
            <dd>{where}</dd>
          </div>
        ) : null}
      </dl>
      <form id={formId} onSubmit={(e) => void save(e)}>
        <Input
          label={target.secret ? t("新密钥值") : t("变量值")}
          className="sv-mono"
          type={target.secret ? "password" : "text"}
          autoComplete="off"
          placeholder={target.secret ? t("输入新的密钥值") : t("输入新的值")}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (err) setErr("");
          }}
        />
      </form>
    </Sheet>
  );
}

function platformTitle(platform: SocialPlatform): string {
  return { bsky: "Bluesky", farcaster: "Farcaster", x: "X", ins: "Instagram" }[platform];
}

function SocialRow({ item, onSelect, t }: { readonly item: SocialAccountState; readonly onSelect: () => void; readonly t: T }) {
  const title = platformTitle(item.platform);
  const sub = item.broken
    ? t("授权已失效，点击重新连接")
    : item.on && item.account
      ? item.queued > 0
        ? t("已连接 @{handle} · {n} 条排期中", { handle: item.account.handle, n: item.queued })
        : t("已连接 @{handle}", { handle: item.account.handle })
      : t("未连接账号");
  return (
    <li className="sv-action-li">
      <button type="button" className="sv-action" onClick={onSelect}>
        <span className="sv-row-main">
          <b>{title}</b>
          <span className={item.broken ? "sv-bad" : "sv-desc"}>{sub}</span>
        </span>
        <span className={`sv-key-val${item.on && !item.broken ? "" : " unset"}`}>
          {item.broken ? t("需重连") : item.on ? t("已连接") : t("连接")}
        </span>
        <i className="hl-go" aria-hidden="true">
          ›
        </i>
      </button>
    </li>
  );
}

function SocialSheet({
  target,
  onClose,
  socialAuth,
  socialLogin,
  socialLogout,
  openExternal,
  toast,
  t,
}: Pick<Actions, "socialAuth" | "socialLogin" | "socialLogout" | "openExternal"> &
  Pick<ServicesProps, "toast" | "t"> & {
    readonly target: SocialAccountState | undefined;
    readonly onClose: () => void;
  }) {
  const [handle, setHandle] = useState(target?.account?.handle ?? "");
  const [secret, setSecret] = useState("");
  const [extra, setExtra] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  if (!target) return null;

  const title = platformTitle(target.platform);
  const isOAuth = target.authKind === "oauth";

  const startOAuth = async (): Promise<void> => {
    if (!socialAuth || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await socialAuth(target.platform);
      if (res.url && openExternal) {
        openExternal(res.url);
        return;
      }
      setErr(t("当前节点未配置跳转授权，请在下方填入访问令牌"));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!socialLogin || busy || !secret.trim()) return;
    setBusy(true);
    setErr("");
    try {
      await socialLogin(target.platform, {
        kind: target.platform === "farcaster" ? "signer" : "password",
        ...(handle.trim() ? { handle: handle.trim() } : {}),
        secret: secret.trim(),
        ...(target.platform === "bsky" && extra.trim() ? { pds: extra.trim() } : {}),
        ...(target.platform === "farcaster" && extra.trim() ? { fid: extra.trim() } : {}),
      });
      onClose();
      toast(t("已连接 {name}", { name: title }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (): Promise<void> => {
    if (!socialLogout || busy) return;
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await socialLogout(target.platform);
      onClose();
      toast(t("已断开 {name}", { name: title }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const hint =
    target.platform === "bsky"
      ? t("填写 Bluesky 句柄与应用专用密码（在 bsky.app 设置中生成），凭据仅由主机加密保管。")
      : target.platform === "farcaster"
        ? t("填写 Farcaster 用户名与已授权的 Signer 密钥或 UUID。")
        : target.platform === "ins"
          ? t("支持 Instagram Creator / Business 专业号跳转授权，或直接填入长期访问令牌。")
          : t("支持 X OAuth 2.0 跳转授权，或填入个人访问令牌。");

  const secretLabel =
    target.platform === "bsky" ? t("应用专用密码") : target.platform === "farcaster" ? t("Signer 密钥或 UUID") : t("访问令牌");

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      description={hint}
      closeLabel={t("关闭")}
      className="sv-key-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          {target.on ? (
            <Button variant="danger" disabled={busy} onClick={() => void disconnect()}>
              {confirmDisconnect ? t("再点一次确认断开") : t("断开连接")}
            </Button>
          ) : (
            <span />
          )}
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("取消")}
            </Button>
            {isOAuth ? (
              <Button variant="secondary" disabled={busy} onClick={() => void startOAuth()}>
                {t("跳转授权")}
              </Button>
            ) : null}
            <Button variant="primary" type="submit" form={formId} disabled={busy || !secret.trim()}>
              {t("保存连接")}
            </Button>
          </div>
        </div>
      }
    >
      {target.on && target.account ? (
        <dl className="sv-meta-list">
          <div>
            <dt>{t("当前账号")}</dt>
            <dd>@{target.account.handle}</dd>
          </div>
          <div>
            <dt>{t("待发排期")}</dt>
            <dd>{t("{n} 条", { n: target.queued })}</dd>
          </div>
        </dl>
      ) : null}
      <form id={formId} className="sv-social-form" onSubmit={(e) => void submit(e)}>
        <Input
          label={t("账号名（Handle）")}
          autoComplete="off"
          placeholder={target.platform === "bsky" ? "alice.bsky.social" : "alice"}
          value={handle}
          onChange={(e) => {
            setHandle(e.target.value);
            if (err) setErr("");
          }}
        />
        <Input
          label={secretLabel}
          className="sv-mono"
          type="password"
          autoComplete="off"
          placeholder={t("粘贴密码或令牌")}
          value={secret}
          onChange={(e) => {
            setSecret(e.target.value);
            if (err) setErr("");
          }}
        />
        {target.platform === "bsky" ? (
          <Input
            label={t("PDS 地址（可选）")}
            className="sv-mono"
            autoComplete="off"
            placeholder="https://bsky.social"
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
          />
        ) : target.platform === "farcaster" ? (
          <Input
            label={t("FID（可选）")}
            className="sv-mono"
            autoComplete="off"
            placeholder="12345"
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
          />
        ) : null}
      </form>
    </Sheet>
  );
}
