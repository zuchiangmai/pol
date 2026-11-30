import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import {
  CAT_MAX,
  type EchoCreatorHandle,
  type EchoMentionRole,
  type EchoSeed,
  type EchoVerdict,
  type EchoWatchInput,
  type EchoWatchKind,
  type EchoWatchView,
} from "../model.ts";
import type { EchoProps } from "./face.ts";
import { ALL_CHANNEL_IDS, CHANNEL_GROUP_LABELS, defaultTermsOf, PLATFORM_NAMES, ymdLabel } from "./lib/ev.ts";
import { dayBadgeText, MetricChips, PlatformPill, QuoteHighlight, RolePill } from "./parts.tsx";

function splitLinesOrCommas(raw: string): string[] {
  return raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseHandlesText(raw: string): EchoCreatorHandle[] {
  const out: EchoCreatorHandle[] = [];
  for (const item of splitLinesOrCommas(raw)) {
    const idx = item.indexOf(":");
    if (idx > 0 && !item.startsWith("http://") && !item.startsWith("https://")) {
      const pf = item.slice(0, idx).trim().toLowerCase();
      const handle = item
        .slice(idx + 1)
        .trim()
        .replace(/^@/, "");
      if (pf && handle) out.push({ pf, handle });
      continue;
    }
    const handle = item.replace(/^@/, "").trim();
    if (handle) out.push({ pf: "x", handle });
  }
  return out;
}

function formatHandlesText(handles: readonly EchoCreatorHandle[]): string {
  return handles.map((h) => `${h.pf}:${h.handle}`).join("\n");
}

function parseRoleValue(val: string): EchoMentionRole {
  return val === "own" || val === "org" ? val : "person";
}

function channelCatalogOf(
  svc: ReturnType<EchoProps["useEcho"]> extends never
    ? never
    : {
        readonly channels: readonly {
          readonly id: string;
          readonly group: "open" | "global" | "cn" | "web";
          readonly free: boolean;
          readonly on: boolean;
        }[];
      } | null,
) {
  if (svc?.channels && svc.channels.length > 0) return svc.channels;
  return ALL_CHANNEL_IDS.map((id) => ({
    id,
    group:
      id === "bsky" || id === "hn" || id === "github" || id === "mastodon" || id === "reddit"
        ? ("open" as const)
        : id === "farcaster" || id === "x" || id === "youtube"
          ? ("global" as const)
          : id === "bocha" || id === "brave" || id === "tavily" || id === "exa"
            ? ("web" as const)
            : ("cn" as const),
    free: id === "bsky" || id === "hn" || id === "github" || id === "mastodon" || id === "reddit",
    on: id === "bsky" || id === "hn" || id === "github" || id === "mastodon" || id === "reddit",
  }));
}

export function WatchSeedSheet(props: EchoProps & { readonly watch: EchoWatchView; readonly closeHref: string }): ReactNode {
  const { useEcho, saveSeed, saveWatch, suggest, listen, listenWatch, go, toast, t, watch, closeHref } = props;
  const steward = useEcho((s) => s.steward);
  const allEvents = useEcho((s) => s.events);
  const linkedEvent = useEcho((s) => (watch.kind === "event" && watch.eventRef ? s.reports.get(watch.eventRef)?.event : undefined));
  const svc = useEcho((s) => s.service);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);

  const isCreator = watch.kind === "creator";
  const isCalendarEvent = watch.kind === "event" && Boolean(watch.eventRef && linkedEvent);

  const [titleText, setTitleText] = useState(watch.title);
  const [aboutText, setAboutText] = useState(watch.about);
  const [roleLabel, setRoleLabel] = useState(watch.kind === "creator" ? watch.roleLabel : "");
  const [cat, setCat] = useState(watch.kind === "event" ? watch.cat : "");
  const [tagsText, setTagsText] = useState(() => {
    if (watch.terms.length > 0) return watch.terms.join("\n");
    if (linkedEvent) return defaultTermsOf(linkedEvent, allEvents).join("\n");
    return watch.title;
  });
  const [excludeText, setExcludeText] = useState(() => watch.exclude.join(", "));
  const [accountsText, setAccountsText] = useState(() =>
    watch.kind === "creator" ? formatHandlesText(watch.handles) : watch.accounts.join(", "),
  );
  const [domainsText, setDomainsText] = useState(() => (watch.kind === "creator" ? watch.domains.join(", ") : ""));
  const [linksText, setLinksText] = useState(() => (watch.kind === "event" ? watch.links.join("\n") : ""));
  const [queriesText, setQueriesText] = useState(() => watch.queries.join("\n"));
  const [selectedChannels, setSelectedChannels] = useState<readonly string[]>(() =>
    watch.sources.length > 0 ? watch.sources : ["bsky", "hn", "github", "mastodon", "reddit"],
  );
  const [maxCalls, setMaxCalls] = useState<number>(svc?.caps.run ?? 30);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [err, setErr] = useState("");

  const buildSeed = (): EchoSeed => ({
    cat: cat.trim().slice(0, CAT_MAX),
    tags: splitLinesOrCommas(tagsText),
    exclude: splitLinesOrCommas(excludeText),
    accounts: splitLinesOrCommas(accountsText).map((a) => a.replace(/^@/, "")),
    links: splitLinesOrCommas(linksText),
    queries: splitLinesOrCommas(queriesText),
    sources: selectedChannels,
  });

  const buildWatchInput = (): EchoWatchInput => {
    if (watch.kind === "creator") {
      return {
        kind: "creator",
        title: titleText.trim() || watch.title,
        about: aboutText.trim(),
        roleLabel: roleLabel.trim(),
        ...(watch.did ? { did: watch.did } : {}),
        handles: parseHandlesText(accountsText),
        domains: splitLinesOrCommas(domainsText),
        terms: splitLinesOrCommas(tagsText),
        exclude: splitLinesOrCommas(excludeText),
        queries: splitLinesOrCommas(queriesText),
        sources: selectedChannels,
      };
    }
    return {
      kind: "event",
      title: titleText.trim() || watch.title,
      about: aboutText.trim(),
      start: watch.start,
      ...(watch.end !== null ? { end: watch.end } : {}),
      ...(watch.eventRef ? { eventRef: watch.eventRef } : {}),
      place: watch.place,
      speakers: watch.speakers,
      cat: cat.trim().slice(0, CAT_MAX),
      terms: splitLinesOrCommas(tagsText),
      exclude: splitLinesOrCommas(excludeText),
      queries: splitLinesOrCommas(queriesText),
      sources: selectedChannels,
    };
  };

  const persistConfig = async (): Promise<void> => {
    if (isCalendarEvent) {
      await saveSeed(watch.id, buildSeed());
      return;
    }
    await saveWatch(buildWatchInput(), watch.id);
  };

  const onSaveOnly = (): void => {
    setBusy(true);
    setErr("");
    void persistConfig()
      .then(() => {
        toast(isCreator ? t("已保存创作者追踪配置") : t("已保存本场传播种子"));
        go(closeHref);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const onSuggest = (): void => {
    setSuggesting(true);
    setErr("");
    void suggest(watch.id, splitLinesOrCommas(tagsText))
      .then((qs) => {
        setQueriesText(qs.join("\n"));
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setSuggesting(false));
  };

  const onStartListen = (): void => {
    setBusy(true);
    setErr("");
    const run = isCalendarEvent ? listen(watch.id, buildSeed(), maxCalls) : persistConfig().then(() => listenWatch(watch.id, maxCalls));
    void run
      .then(() => {
        toast(t("已发起多渠道检索"));
        go(closeHref);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const toggleChannel = (id: string): void => {
    setSelectedChannels((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const channelList = channelCatalogOf(svc);
  const groups: ("open" | "global" | "cn" | "web")[] = ["open", "global", "cn", "web"];
  const isPrivateCalendarEvent = Boolean(linkedEvent && linkedEvent.scope === "link");

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go(closeHref);
      }}
      title={isCreator ? t("创作者账号与检索配置") : steward ? t("传播种子与多渠道检索") : t("本场传播种子")}
      description={
        isCreator
          ? t("维护创作者各平台原发账号、检索词与负向排除词，精准区分原发动态与外部回声。")
          : t("填写活动类别、话题标签、讲者账号与外链，提升反链归因与检索准确度。")
      }
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn" disabled={busy} onClick={onSaveOnly}>
            {isCreator ? t("保存配置") : t("保存种子")}
          </button>
          {steward && svcAvailable && !isPrivateCalendarEvent ? (
            <button type="button" className="ec-btn primary" disabled={busy || selectedChannels.length === 0} onClick={onStartListen}>
              {busy ? t("启动中…") : t("开始检索（上限 {n} 次调用）", { n: maxCalls })}
            </button>
          ) : null}
        </div>
      }
    >
      <div className="ec-form">
        {!isCalendarEvent ? (
          <div className="ec-form-row">
            <label className="ec-field">
              <span>{isCreator ? t("创作者名称") : t("事件名称")}</span>
              <input type="text" className="ec-input" value={titleText} onChange={(ev) => setTitleText(ev.target.value)} />
            </label>
            {isCreator ? (
              <label className="ec-field">
                <span>{t("创作者定位说明")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={roleLabel}
                  onChange={(ev) => setRoleLabel(ev.target.value)}
                  placeholder={t("例如：社区官方号、人类学学者、独立开发者")}
                />
              </label>
            ) : (
              <label className="ec-field">
                <span>{t("事件类别")}</span>
                <input
                  type="text"
                  className="ec-input"
                  maxLength={CAT_MAX}
                  value={cat}
                  onChange={(ev) => setCat(ev.target.value)}
                  placeholder={t("例如：公共对谈、社区议题、工作坊")}
                />
              </label>
            )}
          </div>
        ) : (
          <label className="ec-field">
            <span>{t("活动类别（用于同类 T+7d 分位对比）")}</span>
            <input
              type="text"
              className="ec-input"
              maxLength={CAT_MAX}
              value={cat}
              onChange={(ev) => setCat(ev.target.value)}
              placeholder={t("例如：工作坊、沙龙、共学、黑客松")}
            />
          </label>
        )}

        {!isCalendarEvent ? (
          <label className="ec-field">
            <span>{isCreator ? t("创作者简介") : t("事件背景摘要")}</span>
            <textarea className="ec-textarea" rows={2} value={aboutText} onChange={(ev) => setAboutText(ev.target.value)} />
          </label>
        ) : null}

        <label className="ec-field">
          <span>{isCreator ? t("外部提及核心词（每行或逗号分隔）") : t("核心话题词 / 标签（每行或逗号分隔）")}</span>
          <textarea
            className="ec-textarea"
            rows={3}
            value={tagsText}
            onChange={(ev) => setTagsText(ev.target.value)}
            placeholder={t("例如：Zuzalu 清迈、Zu 协议工作坊")}
          />
        </label>

        <label className="ec-field">
          <span>{t("负向排除词（命中即过滤，逗号分隔）")}</span>
          <input
            type="text"
            className="ec-input"
            value={excludeText}
            onChange={(ev) => setExcludeText(ev.target.value)}
            placeholder={t("例如：游戏沙盒, Minecraft, 广告抽奖")}
          />
        </label>

        {isCreator ? (
          <div className="ec-form-row">
            <label className="ec-field">
              <span>{t("创作者各平台原发账号（每行一条，格式 平台:账号）")}</span>
              <textarea
                className="ec-textarea"
                rows={3}
                value={accountsText}
                onChange={(ev) => setAccountsText(ev.target.value)}
                placeholder={"x:zuchiangmai\nxhs:4Seas清迈\nwx:ZuzaluChiangMai"}
              />
            </label>
            <label className="ec-field">
              <span>{t("绑定独立网站 / 域名（自动识别原发与外链）")}</span>
              <textarea
                className="ec-textarea"
                rows={3}
                value={domainsText}
                onChange={(ev) => setDomainsText(ev.target.value)}
                placeholder={"zuchiangmai.com\n4seas.io"}
              />
            </label>
          </div>
        ) : (
          <div className="ec-form-row">
            <label className="ec-field">
              <span>{t("发起人与讲者社媒账号（自动归为「官方发布」）")}</span>
              <input
                type="text"
                className="ec-input"
                value={accountsText}
                onChange={(ev) => setAccountsText(ev.target.value)}
                placeholder="@handle1, @handle2"
              />
            </label>

            <label className="ec-field">
              <span>{t("报名与宣发外链（Luma / 公众号 / 推文）")}</span>
              <input
                type="text"
                className="ec-input"
                value={linksText}
                onChange={(ev) => setLinksText(ev.target.value)}
                placeholder="https://lu.ma/..."
              />
            </label>
          </div>
        )}

        {steward ? (
          <>
            <div className="ec-field">
              <div className="ec-field-head">
                <span>{t("多视角组合检索词（每行一条，支持空格分词匹配）")}</span>
                <button type="button" className="ec-link-btn" disabled={suggesting} onClick={onSuggest}>
                  {suggesting ? t("生成中…") : t("AI 生成检索词")}
                </button>
              </div>
              <textarea
                className="ec-textarea"
                rows={3}
                value={queriesText}
                onChange={(ev) => setQueriesText(ev.target.value)}
                placeholder={t("留空时默认按活动标题与核心标签检索")}
              />
            </div>

            <div className="ec-field">
              <div className="ec-field-head">
                <span>{t("检索渠道（未配钥的受限渠道可在「设置」中开启）")}</span>
                <a className="ec-link-subtle" href="/echo/settings">
                  {t("管理渠道钥匙 ›")}
                </a>
              </div>

              {groups.map((grp) => {
                const items = channelList.filter((c) => c.group === grp);
                return (
                  <div key={grp} className="ec-ch-group">
                    <small className="ec-muted">{t(CHANNEL_GROUP_LABELS[grp])}</small>
                    <div className="ec-ch-pills">
                      {items.map((ch) => {
                        const checked = selectedChannels.includes(ch.id);
                        const label = PLATFORM_NAMES[ch.id] ?? ch.id;
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            disabled={!ch.on}
                            className={`ec-chip${checked && ch.on ? " on" : ""}${!ch.on ? " off" : ""}`}
                            onClick={() => toggleChannel(ch.id)}
                            title={!ch.on ? t("需在设置中配置对应服务商钥匙") : ""}
                          >
                            {label}
                            {ch.free ? ` · ${t("免钥")}` : ""}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            <label className="ec-field">
              <span>
                {t("本轮硬性调用上限（本月已用 {u} / {m} 次）", {
                  u: fmt.number(svc?.usage.calls ?? 0),
                  m: fmt.number(svc?.caps.month ?? 400),
                })}
              </span>
              <input
                type="number"
                className="ec-input short"
                min={1}
                max={svc?.caps.run ?? 100}
                value={maxCalls}
                onChange={(ev) => setMaxCalls(Math.max(1, Number(ev.target.value) || 1))}
              />
            </label>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}

interface UndoEntry {
  readonly keys: readonly string[];
  readonly prevVerdict: EchoVerdict;
  readonly prevRole: EchoMentionRole;
}

export function CheckSheet(props: EchoProps & { readonly watch: EchoWatchView; readonly closeHref: string }): ReactNode {
  const { judge, keys: listenKeys, go, toast, t, watch, closeHref } = props;
  const isCreator = watch.kind === "creator";

  const [tab, setTab] = useState<"pending" | "confirmed" | "excluded">("pending");
  const [cursor, setCursor] = useState(0);
  const [undoStack, setUndoStack] = useState<readonly UndoEntry[]>([]);
  const [err, setErr] = useState("");

  const list = tab === "pending" ? watch.pending : tab === "confirmed" ? watch.confirmed : watch.excluded;

  const safeCursor = list.length === 0 ? 0 : Math.min(cursor, list.length - 1);
  const activeItem = list[safeCursor];

  const applyVerdict = (targetKeys: readonly string[], v: EchoVerdict, role?: EchoMentionRole): void => {
    if (targetKeys.length === 0) return;
    const first = watch.mentions.find((m) => m.key === targetKeys[0]);
    if (first) {
      setUndoStack((prev) => [...prev.slice(-19), { keys: targetKeys, prevVerdict: first.verdict, prevRole: first.role }]);
    }
    setErr("");
    void judge(watch.id, targetKeys, v, role).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };

  const undoLast = (): void => {
    const last = undoStack.at(-1);
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    void judge(watch.id, last.keys, last.prevVerdict, last.prevRole)
      .then(() => toast(t("已撤销上一步审核")))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };

  useEffect(() => {
    return listenKeys((ev) => {
      const tag = ev.target instanceof Element ? ev.target.tagName : "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const k = ev.key.toLowerCase();
      if (k === "j") {
        ev.preventDefault();
        setCursor((c) => Math.min(Math.max(0, list.length - 1), c + 1));
      } else if (k === "k") {
        ev.preventDefault();
        setCursor((c) => Math.max(0, c - 1));
      } else if (k === "y" && activeItem) {
        ev.preventDefault();
        applyVerdict([activeItem.key], "y");
      } else if (k === "n" && activeItem) {
        ev.preventDefault();
        applyVerdict([activeItem.key], "n");
      } else if (k === "u" && activeItem) {
        ev.preventDefault();
        applyVerdict([activeItem.key], "u");
      } else if (k === "z" && !ev.metaKey && !ev.ctrlKey) {
        ev.preventDefault();
        undoLast();
      }
    });
  });

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go(closeHref);
      }}
      title={t("回声候选核验")}
      description={t("核对原文片段是否确实指向当前追踪对象；支持键盘 J/K 切换、Y 确认、N 排除、Z 撤销。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          {undoStack.length > 0 ? (
            <button type="button" className="ec-btn" onClick={undoLast}>
              {t("撤销上一步 (Z)")}
            </button>
          ) : null}
          {tab === "pending" && list.length > 1 ? (
            <button
              type="button"
              className="ec-btn"
              onClick={() =>
                applyVerdict(
                  list.map((x) => x.key),
                  "y",
                )
              }
            >
              {t("全部确认 ({n})", { n: list.length })}
            </button>
          ) : null}
          <button type="button" className="ec-btn primary" onClick={() => go(closeHref)}>
            {t("完成")}
          </button>
        </div>
      }
    >
      <div className="ec-check-tabs">
        <button
          type="button"
          className={`ec-chip${tab === "pending" ? " on" : ""}`}
          onClick={() => {
            setTab("pending");
            setCursor(0);
          }}
        >
          {t("待确认 ({n})", { n: watch.pending.length })}
        </button>
        <button
          type="button"
          className={`ec-chip${tab === "confirmed" ? " on" : ""}`}
          onClick={() => {
            setTab("confirmed");
            setCursor(0);
          }}
        >
          {t("已确认 ({n})", { n: watch.confirmed.length })}
        </button>
        <button
          type="button"
          className={`ec-chip${tab === "excluded" ? " on" : ""}`}
          onClick={() => {
            setTab("excluded");
            setCursor(0);
          }}
        >
          {t("已排除 ({n})", { n: watch.excludedCount })}
        </button>
      </div>

      {list.length === 0 ? (
        <p className="ec-empty">{t("当前队列已清空。")}</p>
      ) : (
        <div className="ec-check-list">
          {list.map((m, idx) => {
            const focused = idx === safeCursor;
            return (
              <article key={m.key} className={`ec-ev-card check${focused ? " focused" : ""}`}>
                <div className="ec-ev-top">
                  <PlatformPill pf={m.pf} />
                  <RolePill role={m.role} creatorMode={isCreator} t={t} />
                  {m.author ? <span className="ec-ev-author">@{m.author}</span> : null}
                  <span className="ec-muted">{isCreator ? (m.at ? ymdLabel(m.at) : t("长期收录")) : dayBadgeText(m.day, t)}</span>
                  {m.via === "hand" ? <span className="ec-prec">{t("居民贴链")}</span> : null}
                  {m.q ? <span className="ec-muted">#{m.q}</span> : null}
                  <span className="grow" />
                  <MetricChips m={m} t={t} />
                </div>

                {m.title ? (
                  <a className="ec-ev-title" href={m.url} target="_blank" rel="noreferrer">
                    {m.title}
                  </a>
                ) : null}

                {m.quote ? (
                  <p className="ec-ev-quote">
                    <QuoteHighlight text={m.quote} quote={m.quote} />
                  </p>
                ) : null}

                <div className="ec-check-actions">
                  <a className="ec-link-subtle" href={m.url} target="_blank" rel="noreferrer">
                    {t("打开原链 ↗")}
                  </a>
                  <span className="grow" />
                  <select
                    className="ec-select"
                    value={m.role}
                    aria-label={t("作者角色")}
                    onChange={(ev) => applyVerdict([m.key], m.verdict, parseRoleValue(ev.target.value))}
                  >
                    <option value="person">{t("独立参与者")}</option>
                    <option value="org">{t("媒体与机构")}</option>
                    <option value="own">{isCreator ? t("创作者原发") : t("官方发布")}</option>
                  </select>
                  <button
                    type="button"
                    className={`ec-btn small${m.verdict === "y" ? " primary" : ""}`}
                    onClick={() => applyVerdict([m.key], "y")}
                  >
                    {t("确认收录 (Y)")}
                  </button>
                  <button type="button" className="ec-btn small" onClick={() => applyVerdict([m.key], "n")}>
                    {t("无关排除 (N)")}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}

export function NewWatchSheet(props: EchoProps): ReactNode {
  const { useEcho, actions, saveWatch, go, toast, t } = props;
  const steward = useEcho((s) => s.steward);
  const me = useEcho((s) => s.me);

  const [kind, setKind] = useState<EchoWatchKind>("event");
  const [title, setTitle] = useState("");
  const [dateStr, setDateStr] = useState(() => ymdLabel(Date.now()));
  const [place, setPlace] = useState("");
  const [cat, setCat] = useState("");
  const [roleLabel, setRoleLabel] = useState("");
  const [didInput, setDidInput] = useState(() => me ?? "");
  const [handlesText, setHandlesText] = useState("");
  const [domainsText, setDomainsText] = useState("");
  const [termsText, setTermsText] = useState("");
  const [excludeText, setExcludeText] = useState("");
  const [about, setAbout] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const onCreate = (): void => {
    const cleanTitle = title.trim();
    if (!cleanTitle || busy) return;
    setBusy(true);
    setErr("");

    const terms = splitLinesOrCommas(termsText);
    const effectiveTerms = terms.length > 0 ? terms : [cleanTitle];
    const exclude = splitLinesOrCommas(excludeText);

    const parsedDate = Date.parse(`${dateStr}T00:00:00Z`);
    const startTs = Number.isFinite(parsedDate) ? parsedDate : Date.now();
    const creatorDid = steward ? didInput.trim() : (me ?? "");

    const input: EchoWatchInput =
      kind === "event"
        ? {
            kind: "event",
            title: cleanTitle,
            about: about.trim(),
            start: startTs,
            place: place.trim(),
            cat: cat.trim().slice(0, CAT_MAX),
            terms: effectiveTerms,
            exclude,
          }
        : {
            kind: "creator",
            title: cleanTitle,
            about: about.trim(),
            roleLabel: roleLabel.trim(),
            ...(creatorDid ? { did: creatorDid } : {}),
            handles: parseHandlesText(handlesText),
            domains: splitLinesOrCommas(domainsText),
            terms: effectiveTerms,
            exclude,
          };

    void saveWatch(input)
      .then((newId) => {
        actions.selectWatch(newId);
        toast(t("已创建追踪单"));
        go(`/echo/w/${encodeURIComponent(newId)}`);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go("/echo");
      }}
      title={t("新建回声追踪")}
      description={t("选择追踪「事件」的过程与观点分歧，或长期追踪「创作者」的原发与外部回响。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn" onClick={() => go("/echo")}>
            {t("取消")}
          </button>
          <button type="button" className="ec-btn primary" disabled={busy || title.trim() === ""} onClick={onCreate}>
            {busy ? t("创建中…") : t("创建追踪单")}
          </button>
        </div>
      }
    >
      <div className="ec-form">
        <div className="ec-field">
          <span>{t("追踪类型")}</span>
          <div className="ec-seg">
            <button type="button" className={`ec-seg-btn${kind === "event" ? " on" : ""}`} onClick={() => setKind("event")}>
              {t("事件")}
            </button>
            <button type="button" className={`ec-seg-btn${kind === "creator" ? " on" : ""}`} onClick={() => setKind("creator")}>
              {t("创作者")}
            </button>
          </div>
        </div>

        {kind === "event" ? (
          <>
            <label className="ec-field">
              <span>{t("事件名称")}</span>
              <input
                type="text"
                className="ec-input"
                value={title}
                onChange={(ev) => setTitle(ev.target.value)}
                placeholder={t("例如：Sandbox × 项飙：重建「附近」与数字游牧")}
              />
            </label>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("事件起始日期")}</span>
                <input type="date" className="ec-input" value={dateStr} onChange={(ev) => setDateStr(ev.target.value)} />
              </label>
              <label className="ec-field">
                <span>{t("发生地点或场景（选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={place}
                  onChange={(ev) => setPlace(ev.target.value)}
                  placeholder={t("例如：新加坡现场 / 4Seas 大厅")}
                />
              </label>
            </div>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("事件类别（选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  maxLength={CAT_MAX}
                  value={cat}
                  onChange={(ev) => setCat(ev.target.value)}
                  placeholder={t("例如：公共对谈、政策实测、黑客松")}
                />
              </label>
              <label className="ec-field">
                <span>{t("负向排除词（逗号分隔，选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={excludeText}
                  onChange={(ev) => setExcludeText(ev.target.value)}
                  placeholder={t("例如：游戏沙盒, Minecraft")}
                />
              </label>
            </div>

            <label className="ec-field">
              <span>{t("核心检索词（每行或逗号分隔）")}</span>
              <textarea
                className="ec-textarea"
                rows={2}
                value={termsText}
                onChange={(ev) => setTermsText(ev.target.value)}
                placeholder={t("留空时默认使用事件名称作为检索词")}
              />
            </label>

            <label className="ec-field">
              <span>{t("背景说明（选填）")}</span>
              <textarea
                className="ec-textarea"
                rows={2}
                value={about}
                onChange={(ev) => setAbout(ev.target.value)}
                placeholder={t("简述事件起因与关注重点…")}
              />
            </label>
          </>
        ) : (
          <>
            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("创作者名称")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={title}
                  onChange={(ev) => setTitle(ev.target.value)}
                  placeholder={t("例如：ZuChiangMai 或创作者署名")}
                />
              </label>
              <label className="ec-field">
                <span>{t("创作者定位说明（选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={roleLabel}
                  onChange={(ev) => setRoleLabel(ev.target.value)}
                  placeholder={t("例如：社区官方号、人类学学者、独立创作者")}
                />
              </label>
            </div>

            {steward ? (
              <label className="ec-field">
                <span>{t("绑定创作者城邦身份 did:zu（选填，绑定后本人可贴入与管理链接）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={didInput}
                  onChange={(ev) => setDidInput(ev.target.value)}
                  placeholder="did:zu:..."
                />
              </label>
            ) : (
              <p className="ec-muted-line">{t("创作者单子将绑定你的当前城邦身份；仅本城协调者与你本人可贴入链接。")}</p>
            )}

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("创作者各平台原发账号（每行一条，格式 平台:账号）")}</span>
                <textarea
                  className="ec-textarea"
                  rows={3}
                  value={handlesText}
                  onChange={(ev) => setHandlesText(ev.target.value)}
                  placeholder={"x:zuchiangmai\nxhs:4Seas清迈\nxyz:ZuTalk播客"}
                />
              </label>
              <label className="ec-field">
                <span>{t("独立网站 / 域名（选填，每行一条）")}</span>
                <textarea
                  className="ec-textarea"
                  rows={3}
                  value={domainsText}
                  onChange={(ev) => setDomainsText(ev.target.value)}
                  placeholder={"zuchiangmai.com"}
                />
              </label>
            </div>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("外部讨论检索词（每行或逗号分隔）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={termsText}
                  onChange={(ev) => setTermsText(ev.target.value)}
                  placeholder={t("例如：ZuChiangMai, 4Seas 清迈")}
                />
              </label>
              <label className="ec-field">
                <span>{t("负向排除词（逗号分隔，选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={excludeText}
                  onChange={(ev) => setExcludeText(ev.target.value)}
                  placeholder={t("例如：招聘广告, 同名账号")}
                />
              </label>
            </div>

            <label className="ec-field">
              <span>{t("创作者简介（选填）")}</span>
              <textarea
                className="ec-textarea"
                rows={2}
                value={about}
                onChange={(ev) => setAbout(ev.target.value)}
                placeholder={t("简述该创作者的长期创作主题与社区关联…")}
              />
            </label>
          </>
        )}
      </div>
    </Sheet>
  );
}
