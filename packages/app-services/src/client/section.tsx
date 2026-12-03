import { CAPABILITY_BY_ID, SERVICE_CATEGORIES } from "@pol/svc-kit/catalog";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ChangeEvent, type FormEvent, type ReactNode, useId, useMemo, useRef, useState } from "react";
import type {
  PersonalAiConfig,
  PersonalAiInput,
  ServiceRow,
  ServiceSource,
  SocialAccountState,
  SocialPlatform,
  SourceCard,
  SourceKey,
  SourceKind,
} from "../model.ts";
import { type HallSectionOwner, type ServicesFace, ServicesNav, type ServicesProps } from "./nav.tsx";
import "./services.css";

export type { HallSectionOwner, ServicesFace, ServicesProps };

type T = ServicesProps["t"];
type Actions = Pick<ServicesProps, "choose" | "setKey" | "deleteKey" | "importEnv" | "configurePersonalAi" | "clearPersonalAi">;

const AUTO = "__pol_auto__";
const CONTROL_PLANE_SERVICES = new Set(["switch", "config"]);

const ORDER: Readonly<Record<string, number>> = {
  ai: 1,
  stt: 2,
  zutalk: 3,
  art: 4,
  echo: 5,
  link: 6,
  shot: 7,
  geo: 8,
  feed: 9,
  sola: 10,
  x: 11,
  ins: 12,
  fb: 13,
  bsky: 14,
  farcaster: 15,
  live: 16,
};

const EXTRA_CATEGORY: Readonly<Record<string, string>> = {
  feed: "web",
  x: "channels",
  ins: "channels",
  fb: "channels",
  bsky: "channels",
  farcaster: "channels",
};

const categoryIdOf = (name: string): string => CAPABILITY_BY_ID.get(name)?.category ?? EXTRA_CATEGORY[name] ?? "infra";
const categoryTitleOf = (catId: string, t: T): string => {
  const title = SERVICE_CATEGORIES.find((c) => c.id === catId)?.title;
  return title ? t(title) : t("其他");
};

const named = (name: string, t: T): string =>
  ({
    ai: "AI",
    stt: t("语音转写"),
    zutalk: t("ZuTalk 实时字幕与额度"),
    art: t("纪念章绘制"),
    echo: t("回声多渠道检索"),
    link: t("链接预览"),
    shot: t("网页截图"),
    geo: t("地点"),
    sola: "Social Layer",
    bsky: "Bluesky",
    farcaster: "Farcaster",
    x: "X",
    ins: "Instagram",
    fb: "Facebook",
    live: t("现场匿名通行"),
  })[name] ??
  CAPABILITY_BY_ID.get(name)?.title ??
  name;

const describe = (name: string, t: T): string =>
  ({
    ai: t("观点归纳、翻译与内容整理"),
    stt: t("活动录音转文字"),
    zutalk: t("签发实时字幕流密钥，执行社区转写与翻译"),
    art: t("绘制活动纪念章与相关搜索"),
    echo: t("跨公开社区、搜索引擎与社交平台检索活动提及"),
    link: t("读取外部网页标题、摘要和题图"),
    shot: t("为个人网站和链接生成预览截图"),
    geo: t("搜索活动地点与坐标"),
    feed: t("拉取播客节目的订阅源"),
    sola: t("从 Social Layer 同步活动"),
    bsky: t("连接 Bluesky 账号发帖、排期与回复"),
    farcaster: t("连接 Farcaster 账号发 Cast、选频道与回复"),
    x: t("连接 X 账号发连帖、排期与回复"),
    ins: t("连接 Instagram 专业号发轮播图与管理评论"),
    fb: t("连接 Facebook 公共主页发图文、排期与管理评论"),
    live: t("盲签签发本场活动通行证并匿名代转现场观点"),
  })[name] ??
  CAPABILITY_BY_ID.get(name)?.summary ??
  "";

const kindLabel = (kind: SourceKind, t: T): string => (kind === "city" ? t("城提供") : kind === "local" ? t("本机") : t("应用"));

const sourceName = (s: ServiceSource, city: string): string => (s.kind === "city" && city ? city : s.label);

const isNonCity = (row: ServiceRow): boolean => {
  const active = row.sources.find((s) => s.id === row.active);
  return active !== undefined && active.kind !== "city";
};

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

export function ServicesSection(props: ServicesProps): ReactNode {
  const {
    useServices,
    useCity,
    toast,
    choose,
    setKey,
    deleteKey,
    importEnv,
    configurePersonalAi,
    clearPersonalAi,
    t,
    section,
    place,
    home = "/settings/hall",
  } = props;
  const rawList = useServices((s) => s.rows);
  const list = useMemo(() => rawList.filter((r) => !CONTROL_PLANE_SERVICES.has(r.name)), [rawList]);
  if (place === "nav") return <ServicesNav {...props} />;
  if (place !== "pane" || section !== "services") return null;
  const postPath = home.endsWith("/settings/hall") ? `${home.slice(0, -"/settings/hall".length)}/post` : "/post";
  return (
    <Pane
      list={list}
      postPath={postPath}
      useServices={useServices}
      useCity={useCity}
      toast={toast}
      choose={choose}
      setKey={setKey}
      deleteKey={deleteKey}
      importEnv={importEnv}
      {...(configurePersonalAi ? { configurePersonalAi } : {})}
      {...(clearPersonalAi ? { clearPersonalAi } : {})}
      t={t}
    />
  );
}

function Pane({
  list,
  postPath,
  useServices,
  useCity,
  toast,
  choose,
  setKey,
  deleteKey,
  importEnv,
  configurePersonalAi,
  clearPersonalAi,
  t,
}: Actions &
  Pick<ServicesProps, "useServices" | "useCity" | "toast" | "t"> & {
    readonly list: readonly ServiceRow[];
    readonly postPath: string;
  }): ReactNode {
  const city = useCity((c) => (c.did ? c.name : ""));
  const resident = useCity((c) => !c.did || c.resident);
  const cards = useServices((s) => s.cards);
  const loose = useServices((s) => s.loose);
  const social = useServices((s) => s.social);
  const personalAi = useServices((s) => s.personalAi);
  const [importOpen, setImportOpen] = useState(false);
  const [personalAiOpen, setPersonalAiOpen] = useState(false);
  const [catFilter, setCatFilter] = useState("");
  const [editing, setEditing] = useState<SourceKey | undefined>(undefined);

  const ordered = sortedRows(list);
  const categoriesPresent = useMemo(() => {
    const seen = new Set(ordered.map((r) => categoryIdOf(r.name)));
    return SERVICE_CATEGORIES.filter((c) => seen.has(c.id));
  }, [ordered]);
  const visibleRows = catFilter ? ordered.filter((r) => categoryIdOf(r.name) === catFilter) : ordered;
  const managedCards = cards.filter((c) => c.source.kind !== "city" || c.keys.length > 0);
  const totalKeys = managedCards.reduce((n, c) => n + c.keys.length, 0) + loose.length;

  return (
    <div className="sv">
      {ordered.length ? (
        <>
          <Summary rows={ordered} city={city} resident={resident} t={t} />
          <h3 className="hl-sub">{t("应用服务")}</h3>
          {ordered.length >= 4 && categoriesPresent.length >= 2 ? (
            <div className="sv-cats" role="tablist" aria-label={t("按能力域筛选")}>
              <button type="button" className={`sv-cat-chip${catFilter === "" ? " on" : ""}`} onClick={() => setCatFilter("")}>
                {t("全部")}
              </button>
              {categoriesPresent.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`sv-cat-chip${catFilter === c.id ? " on" : ""}`}
                  onClick={() => setCatFilter(c.id)}
                >
                  {t(c.title)}
                </button>
              ))}
            </div>
          ) : null}
          <ul className="plain set hl-rows sv-list">
            {visibleRows.map((row) => (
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
              <SocialRow key={item.platform} item={item} href={`${postPath}?connect=${item.platform}`} t={t} />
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
        {configurePersonalAi ? (
          <li className="sv-action-li">
            <button type="button" className="sv-action" data-personal-ai="" onClick={() => setPersonalAiOpen(true)}>
              <span className="sv-row-main">
                <b>{t("个人或本机 AI 来源 (BYOK / Ollama)")}</b>
                <span className="sv-desc">
                  {personalAi
                    ? t("已配置 {label} · {model}（仅保存在本机，可离线独立工作）", {
                        label: personalAi.label,
                        model: personalAi.model,
                      })
                    : t("自带 OpenRouter / OpenAI / DeepSeek 密钥或连接本机 Ollama，优先于城邦默认")}
                </span>
              </span>
              <span className={`sv-key-val${personalAi ? "" : " unset"}`}>{personalAi ? t("已配置") : t("未配置")}</span>
              <i className="hl-go" aria-hidden="true">
                ›
              </i>
            </button>
          </li>
        ) : null}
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
      {configurePersonalAi ? (
        <PersonalAiSheet
          open={personalAiOpen}
          onOpenChange={setPersonalAiOpen}
          current={personalAi}
          configurePersonalAi={configurePersonalAi}
          {...(clearPersonalAi ? { clearPersonalAi } : {})}
          toast={toast}
          t={t}
        />
      ) : null}
      <KeySheet
        key={editing?.name ?? ""}
        target={editing}
        onClose={() => setEditing(undefined)}
        setKey={setKey}
        deleteKey={deleteKey}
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
    <li className="sv-row" data-cat={categoryIdOf(row.name)}>
      <span className="sv-row-main">
        <span className="sv-row-head">
          <b>{title}</b>
          <span className="sv-cat-pill">{categoryTitleOf(categoryIdOf(row.name), t)}</span>
        </span>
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
  return { bsky: "Bluesky", farcaster: "Farcaster", x: "X", ins: "Instagram", fb: "Facebook" }[platform];
}

const PERSONAL_AI_PRESETS: readonly { readonly id: string; readonly label: string; readonly baseUrl: string; readonly model: string }[] = [
  { id: "ollama", label: "本机 Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:8b" },
  { id: "openrouter", label: "个人 OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.6" },
  { id: "deepseek", label: "个人 DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "openai", label: "个人 OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
];

function PersonalAiSheet({
  open,
  onOpenChange,
  current,
  configurePersonalAi,
  clearPersonalAi,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly current: PersonalAiConfig | undefined;
  readonly configurePersonalAi: (input: PersonalAiInput) => Promise<void>;
  readonly clearPersonalAi?: () => Promise<void>;
  readonly toast: ServicesProps["toast"];
  readonly t: T;
}): ReactNode {
  const [label, setLabel] = useState(current?.label ?? "本机 Ollama");
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? "http://127.0.0.1:11434/v1");
  const [model, setModel] = useState(current?.model ?? "qwen3:8b");
  const [key, setKey] = useState("");
  const [activate, setActivate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  const applyPreset = (p: (typeof PERSONAL_AI_PRESETS)[number]): void => {
    setLabel(p.label);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setErr("");
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await configurePersonalAi({
        label,
        baseUrl,
        model,
        ...(key.trim() ? { key: key.trim() } : {}),
        activate,
      });
      setKey("");
      onOpenChange(false);
      toast(t("已保存个人 AI 来源"));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const clear = async (): Promise<void> => {
    if (!clearPersonalAi || busy) return;
    setBusy(true);
    setErr("");
    try {
      await clearPersonalAi();
      onOpenChange(false);
      toast(t("已移除个人 AI 来源"));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onOpenChange(false);
      }}
      title={t("个人或本机 AI 来源")}
      description={t("密钥与地址仅保存在当前设备并按目标域名隔离发送；不依赖城邦主机，离线亦可对接本机 Ollama。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          {current && clearPersonalAi ? (
            <Button variant="danger" disabled={busy} onClick={() => void clear()}>
              {t("移除来源")}
            </Button>
          ) : null}
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              {t("取消")}
            </Button>
            <Button variant="primary" type="submit" form={formId} disabled={busy}>
              {t("保存来源")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="sv-presets">
        {PERSONAL_AI_PRESETS.map((p) => (
          <button key={p.id} type="button" className="sv-cat-chip" onClick={() => applyPreset(p)}>
            {p.label}
          </button>
        ))}
      </div>
      <form id={formId} className="sv-byok-form" onSubmit={(e) => void submit(e)}>
        <Input label={t("来源名称")} value={label} onChange={(e) => setLabel(e.target.value)} />
        <Input
          label={t("OpenAI 兼容接口地址")}
          className="sv-mono"
          placeholder="http://127.0.0.1:11434/v1"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
        <Input label={t("模型名称")} className="sv-mono" placeholder="qwen3:8b" value={model} onChange={(e) => setModel(e.target.value)} />
        <Input
          label={current?.hasKey ? t("API 密钥（留空保留现有密钥）") : t("API 密钥（本机 Ollama 可留空）")}
          className="sv-mono"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <label className="sv-check">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
          <span>{t("保存后立即切换 AI 服务使用此来源")}</span>
        </label>
      </form>
    </Sheet>
  );
}

function SocialRow({ item, href, t }: { readonly item: SocialAccountState; readonly href: string; readonly t: T }) {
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
      <a className="sv-action" href={href}>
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
      </a>
    </li>
  );
}
