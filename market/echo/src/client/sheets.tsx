import { recordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import {
  CAT_MAX,
  type EchoCreatorHandle,
  type EchoMentionRole,
  type EchoSeed,
  type EchoUntrackedEvent,
  type EchoVerdict,
  type EchoWatchInput,
  type EchoWatchKind,
  type EchoWatchView,
} from "../model.ts";
import { parseUrlLocally } from "../records.ts";
import type { EchoProps } from "./face.ts";
import { ALL_CHANNEL_IDS, CHANNEL_GROUP_LABELS, defaultTermsOf, mdLabel, platformName, wall, ymdLabel } from "./lib/ev.ts";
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
                placeholder={t("x:zuchiangmai\nxhs:4Seas清迈\nwx:ZuzaluChiangMai")}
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
                        const label = platformName(ch.id, t);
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

const CREATOR_PLATFORMS = ["x", "xhs", "wx", "xyz", "bili", "youtube", "github", "bsky", "substack", "weibo"] as const;
const DAY_MS = 86_400_000;

function termsFromTitleText(rawTitle: string, siblingTitles: readonly string[]): string[] {
  const clean = rawTitle.trim();
  if (!clean) return [];
  const parts = clean
    .split(/[：:｜|—–-]/)
    .map((x) => x.trim())
    .filter((x) => [...x].length >= 3 && x !== clean && !siblingTitles.some((o) => o.includes(x)));
  return [...new Set([clean, ...parts])].slice(0, 5);
}

function parseSeedSnippet(raw: string): { readonly url: string; readonly pf: string; readonly suggestedTitle: string } | undefined {
  const parsed = parseUrlLocally(raw);
  if (!parsed) return undefined;
  const stripped = raw
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/复制本条信息.*$/u, " ")
    .replace(/打开小红书.*$/u, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    url: parsed.url,
    pf: parsed.pf,
    suggestedTitle: [...stripped].length >= 4 ? stripped.slice(0, 80) : "",
  };
}

function parseCreatorEntry(selectedPf: string, raw: string): { readonly handle?: EchoCreatorHandle; readonly domain?: string } {
  const clean = raw.trim();
  if (!clean) return {};
  if (/^https?:\/\//i.test(clean)) {
    try {
      const u = new URL(clean);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const segs = u.pathname.split("/").filter(Boolean);
      if (host === "x.com" || host === "twitter.com") {
        const h = segs[0]?.replace(/^@/, "");
        if (h && h !== "i") return { handle: { pf: "x", handle: h, url: clean } };
      }
      if (host === "github.com" && segs[0]) {
        return { handle: { pf: "github", handle: segs[0], url: clean } };
      }
      if (host === "bsky.app" && segs[0] === "profile" && segs[1]) {
        return { handle: { pf: "bsky", handle: segs[1].replace(/^@/, ""), url: clean } };
      }
      if ((host === "xiaohongshu.com" || host === "xhslink.com") && segs.at(-1)) {
        return { handle: { pf: "xhs", handle: segs.at(-1) ?? "", url: clean } };
      }
      if (host === "xiaoyuzhoufm.com" && segs.at(-1)) {
        return { handle: { pf: "xyz", handle: segs.at(-1) ?? "", url: clean } };
      }
      if ((host === "bilibili.com" || host === "space.bilibili.com") && segs.at(-1)) {
        return { handle: { pf: "bili", handle: segs.at(-1) ?? "", url: clean } };
      }
      if (host === "youtube.com" && segs[0]) {
        return { handle: { pf: "youtube", handle: segs[0].replace(/^@/, ""), url: clean } };
      }
      return { domain: host };
    } catch {
      return {};
    }
  }
  if (selectedPf === "domain" || (clean.includes(".") && !clean.startsWith("@") && selectedPf === "substack")) {
    const dom =
      clean
        .replace(/^https?:\/\//i, "")
        .split("/")[0]
        ?.toLowerCase() ?? "";
    return dom ? { domain: dom } : {};
  }
  const h = clean.replace(/^@/, "").trim();
  return h ? { handle: { pf: selectedPf, handle: h } } : {};
}

function buildMultiAngleQueries(
  kind: EchoWatchKind,
  title: string,
  place: string,
  terms: readonly string[],
  handles: readonly EchoCreatorHandle[],
  domains: readonly string[],
): string[] {
  const anchor = terms[0] ?? title.trim();
  if (!anchor) return [];
  if (kind === "creator") {
    const h0 = handles[0]?.handle;
    const out = [...(h0 ? [`"${h0}"`, `${anchor} @${h0}`] : [anchor]), ...(domains[0] ? [domains[0]] : []), `${anchor} 评论`];
    return [...new Set(out.map((x) => x.trim()).filter(Boolean))].slice(0, 6);
  }
  const out = [
    anchor,
    ...(place.trim() ? [`${anchor} ${place.trim()}`] : []),
    ...(terms[1] ? [`${anchor} ${terms[1]}`] : []),
    `${anchor} 现场`,
  ];
  return [...new Set(out.map((x) => x.trim()).filter(Boolean))].slice(0, 6);
}

/** Guided creation sheet for `event` and `creator` Echo watches, including rule transparency and one-step discovery. */
export function NewWatchSheet(props: EchoProps): ReactNode {
  const { useEcho, actions, saveWatch, addLink, listenWatch, go, toast, t } = props;
  const steward = useEcho((s) => s.steward);
  const viewerRole = useEcho((s) => s.viewerRole);
  const me = useEcho((s) => s.me);
  const untrackedEvents = useEcho((s) => s.untrackedEvents);
  const residents = useEcho((s) => s.residents);
  const allEvents = useEcho((s) => s.events);
  const svc = useEcho((s) => s.service);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);

  const importableEvents = steward ? untrackedEvents : untrackedEvents.filter((e) => e.canManage);
  const firstPublicImport = importableEvents.find((e) => e.scope !== "link");
  const siblingTitles = allEvents.map((e) => e.title);

  const [kind, setKind] = useState<EchoWatchKind>(() =>
    !steward && viewerRole === "resident" && importableEvents.length === 0 ? "creator" : "event",
  );
  const [entryMode, setEntryMode] = useState<"calendar" | "link" | "custom">(() => (firstPublicImport ? "calendar" : "custom"));
  const [selectedEventRef, setSelectedEventRef] = useState<string>(() => firstPublicImport?.id ?? "");
  const [seedSnippet, setSeedSnippet] = useState("");
  const [parsedSeed, setParsedSeed] = useState<{ readonly url: string; readonly pf: string } | null>(null);

  const [title, setTitle] = useState(() => firstPublicImport?.title ?? "");
  const [dateStr, setDateStr] = useState(() =>
    firstPublicImport ? ymdLabel(firstPublicImport.start, firstPublicImport.tz) : ymdLabel(Date.now()),
  );
  const [windowMode, setWindowMode] = useState<"standard" | "ongoing">("standard");
  const [place, setPlace] = useState(() => firstPublicImport?.place ?? "");
  const [speakers, setSpeakers] = useState<readonly string[]>(() => firstPublicImport?.speakers ?? []);
  const [cat, setCat] = useState("");
  const [about, setAbout] = useState(() => firstPublicImport?.about ?? "");

  const [creatorBindMode, setCreatorBindMode] = useState<"resident" | "public">("resident");
  const [didInput, setDidInput] = useState(() => me ?? residents[0]?.did ?? "");
  const [roleLabel, setRoleLabel] = useState("");
  const [handles, setHandles] = useState<readonly EchoCreatorHandle[]>([]);
  const [domains, setDomains] = useState<readonly string[]>([]);
  const [newHandlePf, setNewHandlePf] = useState<string>("x");
  const [newHandleInput, setNewHandleInput] = useState("");

  const [terms, setTerms] = useState<readonly string[]>(() =>
    firstPublicImport ? termsFromTitleText(firstPublicImport.title, siblingTitles) : [],
  );
  const [termDraft, setTermDraft] = useState("");
  const [exclude, setExclude] = useState<readonly string[]>([]);
  const [excludeDraft, setExcludeDraft] = useState("");
  const [queries, setQueries] = useState<readonly string[]>([]);
  const [selectedChannels, setSelectedChannels] = useState<readonly string[]>([
    "bsky",
    "hn",
    "github",
    "mastodon",
    "reddit",
    "x",
    "xhs",
    "wx",
    "bocha",
  ]);
  const [maxCalls, setMaxCalls] = useState<number>(svc?.caps.run ?? 30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const applyUntracked = (ev: EchoUntrackedEvent): void => {
    if (ev.scope === "link") return;
    setSelectedEventRef(ev.id);
    setTitle(ev.title);
    setDateStr(ymdLabel(ev.start, ev.tz));
    setPlace(ev.place);
    setSpeakers(ev.speakers);
    setAbout(ev.about);
    setTerms(termsFromTitleText(ev.title, siblingTitles));
    setQueries([]);
  };

  const applyResidentCreator = (did: string, handle?: string): void => {
    setDidInput(did);
    if (handle) {
      if (!title.trim()) setTitle(handle);
      if (!terms.includes(handle)) setTerms((prev) => [...prev, handle]);
    }
  };

  const onExtractSeedSnippet = (): void => {
    const res = parseSeedSnippet(seedSnippet);
    if (!res) {
      setErr(t("未识别到有效的 http(s) 链接"));
      return;
    }
    setErr("");
    setParsedSeed({ url: res.url, pf: res.pf });
    if (res.suggestedTitle && !title.trim()) {
      setTitle(res.suggestedTitle);
      setTerms(termsFromTitleText(res.suggestedTitle, siblingTitles));
    }
  };

  const onAddCreatorEntry = (): void => {
    const res = parseCreatorEntry(newHandlePf, newHandleInput);
    if (!res.handle && !res.domain) return;
    if (res.handle) {
      const h = res.handle;
      setHandles((prev) => (prev.some((x) => x.pf === h.pf && x.handle === h.handle) ? prev : [...prev, h]));
      if (!terms.includes(h.handle)) setTerms((prev) => [...prev, h.handle]);
      if (!title.trim()) setTitle(h.handle);
    }
    if (res.domain) {
      const d = res.domain;
      setDomains((prev) => (prev.includes(d) ? prev : [...prev, d]));
      if (!terms.includes(d)) setTerms((prev) => [...prev, d]);
    }
    setNewHandleInput("");
  };

  const addChipToList = (raw: string, current: readonly string[], setter: (next: readonly string[]) => void, clear: () => void): void => {
    const items = splitLinesOrCommas(raw.replace(/^-/, ""));
    if (items.length === 0) return;
    setter([...new Set([...current, ...items])]);
    clear();
  };

  const onGenerateQueries = (): void => {
    const effectiveTerms = terms.length > 0 ? terms : title.trim() ? [title.trim()] : [];
    setQueries(buildMultiAngleQueries(kind, title, place, effectiveTerms, handles, domains));
  };

  const channelList = channelCatalogOf(svc);
  const groups: ("open" | "cn" | "global" | "web")[] = ["open", "cn", "global", "web"];
  const activeChannels = selectedChannels.filter((id) => channelList.some((c) => c.id === id && c.on));
  const meteredSelectedCount = activeChannels.filter((id) => !channelList.find((c) => c.id === id)?.free).length;
  const estimatedMeteredCalls = Math.min(maxCalls, meteredSelectedCount * Math.max(2, Math.min(3, queries.length || 2)));

  const eventBlockedForResident = kind === "event" && !steward && importableEvents.length === 0;
  const selectedImportObj = entryMode === "calendar" ? importableEvents.find((e) => e.id === selectedEventRef) : undefined;
  const isPrivateSelected = Boolean(selectedImportObj?.scope === "link");
  const canStartDiscoveryNow = steward && svcAvailable && !isPrivateSelected && activeChannels.length > 0;

  const onCreate = (startDiscovery: boolean): void => {
    const cleanTitle = title.trim();
    if (!cleanTitle || busy || eventBlockedForResident) return;
    setBusy(true);
    setErr("");

    const pendingTerms = termDraft.trim() ? splitLinesOrCommas(termDraft) : [];
    const mergedTerms = [...new Set([...terms, ...pendingTerms])];
    const effectiveTerms = mergedTerms.length > 0 ? mergedTerms : [cleanTitle];

    const pendingEx = excludeDraft.trim() ? splitLinesOrCommas(excludeDraft.replace(/^-/, "")) : [];
    const mergedExclude = [...new Set([...exclude, ...pendingEx])];

    const pendingEntry = newHandleInput.trim() ? parseCreatorEntry(newHandlePf, newHandleInput) : {};
    const mergedHandles = pendingEntry.handle ? [...handles, pendingEntry.handle] : handles;
    const mergedDomains = pendingEntry.domain ? [...domains, pendingEntry.domain] : domains;

    const parsedDate = Date.parse(`${dateStr}T00:00:00Z`);
    const startTs = selectedImportObj ? selectedImportObj.start : Number.isFinite(parsedDate) ? parsedDate : Date.now();
    const endTs =
      windowMode === "ongoing"
        ? Math.max(startTs, Date.now()) + 365 * DAY_MS
        : selectedImportObj?.end !== null && selectedImportObj?.end !== undefined
          ? selectedImportObj.end
          : undefined;

    const creatorDid = steward ? (creatorBindMode === "resident" ? didInput.trim() : "") : (me ?? "");

    const input: EchoWatchInput =
      kind === "event"
        ? {
            kind: "event",
            title: cleanTitle,
            about: about.trim(),
            start: startTs,
            ...(endTs !== undefined ? { end: endTs } : {}),
            ...(entryMode === "calendar" && selectedEventRef ? { eventRef: selectedEventRef } : {}),
            place: place.trim(),
            ...(speakers.length > 0 ? { speakers } : {}),
            cat: cat.trim().slice(0, CAT_MAX),
            terms: effectiveTerms,
            exclude: mergedExclude,
            ...(queries.length > 0 ? { queries } : {}),
            ...(activeChannels.length > 0 ? { sources: activeChannels } : {}),
          }
        : {
            kind: "creator",
            title: cleanTitle,
            about: about.trim(),
            roleLabel: roleLabel.trim(),
            ...(creatorDid ? { did: creatorDid } : {}),
            handles: mergedHandles,
            domains: mergedDomains,
            terms: effectiveTerms,
            exclude: mergedExclude,
            ...(queries.length > 0 ? { queries } : {}),
            ...(activeChannels.length > 0 ? { sources: activeChannels } : {}),
          };

    void saveWatch(input)
      .then(async (newId) => {
        if (kind === "event" && parsedSeed?.url) {
          await addLink(newId, parsedSeed.url).catch(() => undefined);
        }
        if (startDiscovery && canStartDiscoveryNow) {
          await listenWatch(newId, maxCalls);
        }
        actions.selectWatch(newId);
        toast(startDiscovery && canStartDiscoveryNow ? t("已创建追踪单并启动首轮调研") : t("已创建追踪单"));
        go(`/echo/w/${recordSlug(newId, cleanTitle)}`);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const closeSheet = (): void => (props.up ? props.up("/echo") : go("/echo"));
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) closeSheet();
      }}
      title={t("新建回声追踪")}
      description={t("仅在此显式立项或开启调研的对象才会进入回声列表；日常未追踪活动不再自动刷屏。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn" onClick={closeSheet}>
            {t("取消")}
          </button>
          {!eventBlockedForResident ? (
            canStartDiscoveryNow ? (
              <>
                <button type="button" className="ec-btn" disabled={busy || title.trim() === ""} onClick={() => onCreate(false)}>
                  {t("仅建单手动贴链")}
                </button>
                <button type="button" className="ec-btn primary" disabled={busy || title.trim() === ""} onClick={() => onCreate(true)}>
                  {busy ? t("启动中…") : t("创建并启动首轮调研")}
                </button>
              </>
            ) : (
              <button type="button" className="ec-btn primary" disabled={busy || title.trim() === ""} onClick={() => onCreate(false)}>
                {busy ? t("创建中…") : t("创建追踪单")}
              </button>
            )
          ) : null}
        </div>
      }
    >
      <div className="ec-form">
        <div className="ec-kind-cards" role="tablist" aria-label={t("追踪类型")}>
          <button
            type="button"
            role="tab"
            aria-selected={kind === "event"}
            className={`ec-kind-card${kind === "event" ? " on" : ""}`}
            onClick={() => setKind("event")}
          >
            <div className="ec-step-top">
              <span className="ec-kind-tag event">{t("事件")}</span>
              <span className="ec-muted">{t("过程与观点分歧")}</span>
            </div>
            <strong className="ec-step-title">{t("一场活动、公共对谈或外部议题")}</strong>
            <span className="ec-muted">{t("梳理起头、发酵与交锋阶段；全体居民可协助贴入链接。")}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={kind === "creator"}
            className={`ec-kind-card${kind === "creator" ? " on" : ""}`}
            onClick={() => setKind("creator")}
          >
            <div className="ec-step-top">
              <span className="ec-kind-tag creator">{t("创作者")}</span>
              <span className="ec-muted">{t("原发与回声归因")}</span>
            </div>
            <strong className="ec-step-title">{t("社区官方号、学者或独立创作者")}</strong>
            <span className="ec-muted">{t("区分本人原发与外部回声；仅协调者与绑定本人可维护和贴链。")}</span>
          </button>
        </div>

        {eventBlockedForResident ? (
          <div className="ec-rule-callout">
            <strong>{t("权限规则：普通居民不能直接新建公共事件追踪单")}</strong>
            <p className="ec-muted-line">
              {t(
                "事件追踪需由本城协调者，或本城活动的发起人开启。你可以切换至「创作者」为自己的身份建立创作回声单，或在已有事件单子内补充链接。",
              )}
            </p>
            <div className="ec-btn-row">
              <button type="button" className="ec-btn small primary" onClick={() => setKind("creator")}>
                {t("切换至创作者追踪")}
              </button>
            </div>
          </div>
        ) : kind === "event" ? (
          <>
            {importableEvents.length > 0 || steward ? (
              <div className="ec-field">
                <span>{t("事件起手方式")}</span>
                <div className="ec-seg">
                  {importableEvents.length > 0 ? (
                    <button
                      type="button"
                      className={`ec-seg-btn${entryMode === "calendar" ? " on" : ""}`}
                      onClick={() => {
                        setEntryMode("calendar");
                        if (firstPublicImport) applyUntracked(firstPublicImport);
                      }}
                    >
                      {t("从本城活动导入 ({n})", { n: importableEvents.length })}
                    </button>
                  ) : null}
                  {steward ? (
                    <>
                      <button
                        type="button"
                        className={`ec-seg-btn${entryMode === "link" ? " on" : ""}`}
                        onClick={() => {
                          setEntryMode("link");
                          setSelectedEventRef("");
                        }}
                      >
                        {t("粘贴首发链接立项")}
                      </button>
                      <button
                        type="button"
                        className={`ec-seg-btn${entryMode === "custom" ? " on" : ""}`}
                        onClick={() => {
                          setEntryMode("custom");
                          setSelectedEventRef("");
                        }}
                      >
                        {t("自由填写外部话题")}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}

            {entryMode === "calendar" && importableEvents.length > 0 ? (
              <div className="ec-import-list">
                {importableEvents.map((ev) => {
                  const isPrivate = ev.scope === "link";
                  const selected = selectedEventRef === ev.id && !isPrivate;
                  return (
                    <button
                      key={ev.id}
                      type="button"
                      disabled={isPrivate}
                      className={`ec-import-card${selected ? " on" : ""}${isPrivate ? " off" : ""}`}
                      onClick={() => applyUntracked(ev)}
                    >
                      <div className="ec-import-main">
                        <strong>{ev.title || t("未命名")}</strong>
                        <span className="ec-muted">
                          {mdLabel(wall(ev.start, ev.tz))}
                          {ev.place ? ` · ${ev.place}` : ""}
                          {ev.came > 0 ? ` · ${t("已签到 {n} 人", { n: ev.came })}` : ""}
                        </span>
                      </div>
                      <span className={`ec-tag${selected ? " primary" : ""}`}>
                        {isPrivate ? t("私密活动禁搜") : selected ? t("已选中") : t("导入")}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {entryMode === "link" ? (
              <div className="ec-rule-box">
                <span className="ec-field-title">{t("粘贴首发文章、推文或分享口令")}</span>
                <div className="ec-handle-adder">
                  <input
                    type="text"
                    className="ec-input"
                    value={seedSnippet}
                    onChange={(ev) => setSeedSnippet(ev.target.value)}
                    placeholder={t("粘贴带链接的分享文案或 https:// 首发报道地址…")}
                  />
                  <button type="button" className="ec-btn small" onClick={onExtractSeedSnippet}>
                    {t("提取标题与链接")}
                  </button>
                </div>
                {parsedSeed ? (
                  <span className="ec-muted">
                    {t("已识别 {pf} 首发链接，创建后自动签入帖子单子。", { pf: platformName(parsedSeed.pf, t) })}
                  </span>
                ) : null}
              </div>
            ) : null}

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
                <span>{t("检索时间窗规则")}</span>
                <select
                  className="ec-select ec-full-select"
                  value={windowMode}
                  onChange={(ev) => setWindowMode(ev.target.value === "ongoing" ? "ongoing" : "standard")}
                >
                  <option value="standard">{t("标准窗口：起始日前 7 天至后 30 天")}</option>
                  <option value="ongoing">{t("长期议题：起始日起持续追踪")}</option>
                </select>
              </label>
            </div>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("发生地点或场景（选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={place}
                  onChange={(ev) => setPlace(ev.target.value)}
                  placeholder={t("例如：4Seas Nimman 大厅")}
                />
              </label>
              <label className="ec-field">
                <span>{t("事件类别（选填）")}</span>
                <input
                  type="text"
                  className="ec-input"
                  maxLength={CAT_MAX}
                  value={cat}
                  onChange={(ev) => setCat(ev.target.value)}
                  placeholder={t("例如：公共对谈、政策舆情、黑客松")}
                />
              </label>
            </div>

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
            <div className="ec-rule-box">
              <div className="ec-field-head">
                <span className="ec-field-title">{t("身份绑定与防污染规则")}</span>
                <span className="ec-muted">{t("仅协调者与绑定本人可贴入链接")}</span>
              </div>
              {steward ? (
                <>
                  <div className="ec-seg">
                    <button
                      type="button"
                      className={`ec-seg-btn${creatorBindMode === "resident" ? " on" : ""}`}
                      onClick={() => setCreatorBindMode("resident")}
                    >
                      {t("绑定本城居民身份")}
                    </button>
                    <button
                      type="button"
                      className={`ec-seg-btn${creatorBindMode === "public" ? " on" : ""}`}
                      onClick={() => setCreatorBindMode("public")}
                    >
                      {t("社区官方号 / 外部创作者")}
                    </button>
                  </div>
                  {creatorBindMode === "resident" ? (
                    <>
                      {residents.length > 0 ? (
                        <div className="ec-ch-pills">
                          {residents.slice(0, 12).map((r) => (
                            <button
                              key={r.did}
                              type="button"
                              className={`ec-chip${didInput === r.did ? " on" : ""}`}
                              onClick={() => applyResidentCreator(r.did, r.handle)}
                            >
                              {r.handle ? `@${r.handle}` : r.did.slice(0, 16)}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      <input
                        type="text"
                        className="ec-input"
                        value={didInput}
                        onChange={(ev) => setDidInput(ev.target.value)}
                        placeholder="did:zu:..."
                        aria-label={t("创作者城邦身份")}
                      />
                    </>
                  ) : (
                    <span className="ec-muted">{t("不绑定个人身份时，仅本城协调者可维护账号与补充链接。")}</span>
                  )}
                </>
              ) : (
                <span className="ec-muted">{t("已自动绑定你的当前城邦身份；创建后仅本城协调者与你本人可维护账号与贴入链接。")}</span>
              )}
            </div>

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

            <div className="ec-rule-box">
              <div>
                <span className="ec-field-title">{t("创作者原发账号与独立域名（双轨归因锚点）")}</span>
                <p className="ec-muted-line">{t("匹配以下账号或域名的内容自动归为「创作者原发」，其余人提及归为「外部回声」。")}</p>
              </div>
              {handles.length > 0 || domains.length > 0 ? (
                <div className="ec-ch-pills">
                  {handles.map((h, idx) => (
                    <span key={`${h.pf}:${h.handle}`} className="ec-term-pill">
                      <strong>{platformName(h.pf, t)}</strong> @{h.handle}
                      <button type="button" aria-label={t("移除")} onClick={() => setHandles((prev) => prev.filter((_, i) => i !== idx))}>
                        ×
                      </button>
                    </span>
                  ))}
                  {domains.map((d, idx) => (
                    <span key={d} className="ec-term-pill">
                      {d}
                      <button type="button" aria-label={t("移除")} onClick={() => setDomains((prev) => prev.filter((_, i) => i !== idx))}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="ec-handle-adder">
                <select
                  className="ec-select"
                  value={newHandlePf}
                  aria-label={t("选择平台")}
                  onChange={(ev) => setNewHandlePf(ev.target.value)}
                >
                  {CREATOR_PLATFORMS.map((pf) => (
                    <option key={pf} value={pf}>
                      {platformName(pf, t)}
                    </option>
                  ))}
                  <option value="domain">{t("独立域名 / 博客")}</option>
                </select>
                <input
                  type="text"
                  className="ec-input"
                  value={newHandleInput}
                  onChange={(ev) => setNewHandleInput(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      onAddCreatorEntry();
                    }
                  }}
                  placeholder={t("输入 @账号、域名，或粘贴个人主页链接自动识别…")}
                />
                <button type="button" className="ec-btn small" onClick={onAddCreatorEntry}>
                  {t("+ 添加账号")}
                </button>
              </div>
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

        {!eventBlockedForResident ? (
          <div className="ec-rule-box">
            <div className="ec-field-head">
              <span className="ec-field-title">{t("检索匹配与噪音排除规则")}</span>
              {steward ? (
                <button type="button" className="ec-link-btn" onClick={onGenerateQueries}>
                  {t("生成多视角检索词")}
                </button>
              ) : null}
            </div>

            <div className="ec-field">
              <span className="ec-muted">{t("核心检索词（留空默认按名称检索；多词空格分隔须同时命中）")}</span>
              {terms.length > 0 ? (
                <div className="ec-ch-pills">
                  {terms.map((item, idx) => (
                    <span key={item} className="ec-term-pill">
                      {item}
                      <button type="button" aria-label={t("移除")} onClick={() => setTerms((prev) => prev.filter((_, i) => i !== idx))}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="ec-handle-adder">
                <input
                  type="text"
                  className="ec-input"
                  value={termDraft}
                  onChange={(ev) => setTermDraft(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      addChipToList(termDraft, terms, setTerms, () => setTermDraft(""));
                    }
                  }}
                  placeholder={t("输入关键词或标签后按回车添加…")}
                />
                <button
                  type="button"
                  className="ec-btn small"
                  onClick={() => addChipToList(termDraft, terms, setTerms, () => setTermDraft(""))}
                >
                  {t("添加")}
                </button>
              </div>
            </div>

            <div className="ec-field">
              <span className="ec-muted">{t("负向排除词（标题或正文命中任一排除词直接前置丢弃，不耗判定额度）")}</span>
              {exclude.length > 0 ? (
                <div className="ec-ch-pills">
                  {exclude.map((item, idx) => (
                    <span key={item} className="ec-term-pill warn">
                      -{item}
                      <button type="button" aria-label={t("移除")} onClick={() => setExclude((prev) => prev.filter((_, i) => i !== idx))}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="ec-handle-adder">
                <input
                  type="text"
                  className="ec-input"
                  value={excludeDraft}
                  onChange={(ev) => setExcludeDraft(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      addChipToList(excludeDraft, exclude, setExclude, () => setExcludeDraft(""));
                    }
                  }}
                  placeholder={t("例如：Minecraft, 招聘广告, 抽奖")}
                />
                <button
                  type="button"
                  className="ec-btn small"
                  onClick={() => addChipToList(excludeDraft, exclude, setExclude, () => setExcludeDraft(""))}
                >
                  {t("添加排除")}
                </button>
              </div>
            </div>

            {steward && queries.length > 0 ? (
              <div className="ec-field">
                <span className="ec-muted">{t("将下发的多视角组合查询：")}</span>
                <div className="ec-ch-pills">
                  {queries.map((q, idx) => (
                    <span key={q} className="ec-term-pill">
                      {q}
                      <button type="button" aria-label={t("移除")} onClick={() => setQueries((prev) => prev.filter((_, i) => i !== idx))}>
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {steward ? (
              <div className="ec-field">
                <div className="ec-field-head">
                  <span>
                    {t("检索渠道与调用预算（预计首轮 ≤ {est} 次计费调用 · 单轮上限 {max} 次）", {
                      est: estimatedMeteredCalls,
                      max: maxCalls,
                    })}
                  </span>
                  <input
                    type="number"
                    className="ec-input short"
                    min={1}
                    max={svc?.caps.run ?? 100}
                    value={maxCalls}
                    aria-label={t("单轮硬性调用上限")}
                    onChange={(ev) => setMaxCalls(Math.max(1, Number(ev.target.value) || 1))}
                  />
                </div>
                {groups.map((grp) => {
                  const items = channelList.filter((c) => c.group === grp);
                  return (
                    <div key={grp} className="ec-ch-group">
                      <small className="ec-muted">{t(CHANNEL_GROUP_LABELS[grp])}</small>
                      <div className="ec-ch-pills">
                        {items.map((ch) => {
                          const checked = selectedChannels.includes(ch.id);
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              disabled={!ch.on}
                              className={`ec-chip${checked && ch.on ? " on" : ""}${!ch.on ? " off" : ""}`}
                              onClick={() =>
                                setSelectedChannels((prev) => (prev.includes(ch.id) ? prev.filter((x) => x !== ch.id) : [...prev, ch.id]))
                              }
                            >
                              {platformName(ch.id, t)}
                              {ch.free ? ` · ${t("免钥")}` : ""}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

/** Reference sheet documenting Echo's admission, permission, filtering, and attribution rules. */
export function RulesSheet(props: EchoProps): ReactNode {
  const { go, t } = props;
  const closeSheet = (): void => (props.up ? props.up("/echo") : go("/echo"));
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) closeSheet();
      }}
      title={t("回声追踪与归因规则")}
      description={t("明确界定什么内容进入回声列表、各角色权限边界、噪音过滤机制与双轨归因口径。")}
      closeLabel={t("关闭")}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn primary" onClick={closeSheet}>
            {t("知道了")}
          </button>
        </div>
      }
    >
      <div className="ec-rules-grid">
        <section className="ec-rule-sec">
          <h4>{t("1. 列表准入：不触发不入列")}</h4>
          <p className="ec-muted-line">
            {t(
              "未开启回声调研的日常日历活动不会自动进入左侧追踪列表，避免「0 篇」例会刷屏；可在「+ 新建追踪 → 从本城活动导入」中按需选用并启动调研。仅限持链接者的私密活动不发起全网检索。",
            )}
          </p>
        </section>
        <section className="ec-rule-sec">
          <h4>{t("2. 权限边界：事件开放共创，创作者严格防污染")}</h4>
          <p className="ec-muted-line">
            {t(
              "事件追踪由本城协调者或对应活动的发起人建立，全体居民均可补充相关链接（管理者直通收录，普通居民进入「待确认」）。创作者追踪仅协调者与绑定该身份的创作者本人可建立、维护账号与贴入链接。",
            )}
          </p>
        </section>
        <section className="ec-rule-sec">
          <h4>{t("3. 检索过滤：三级漏斗与计费熔断")}</h4>
          <p className="ec-muted-line">
            {t(
              "① 标题或正文命中「负向排除词」直接前置丢弃，不耗判定额度；② 付费渠道首屏有效率低于 10% 时自动熔断停翻；③ 命中活动外链或多重锚点直通收录，模糊同名项进入「待确认」队列人工拍板。",
            )}
          </p>
        </section>
        <section className="ec-rule-sec">
          <h4>{t("4. 归因口径：剥离官方自发与单篇作品回响")}</h4>
          <p className="ec-muted-line">
            {t(
              "事件中发起人与讲者账号发布的动态归为「官方发布」，不虚增城外独立提及数。创作者单子中匹配绑定账号或独立域名的动态归为「创作者原发」，外部引用或 14 天内命中标题词的讨论自动归因至对应作品。",
            )}
          </p>
        </section>
      </div>
    </Sheet>
  );
}
