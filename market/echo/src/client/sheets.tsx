// Event-level sheets for `@pol-market/echo`:
// 1. `SeedAndListenSheet`: hosts & coordinators manage category, tags, accounts, and links;
//    coordinators additionally pick pluggable channels, generate AI multi-angle queries,
//    set hard call caps, and launch multi-channel discovery.
// 2. `CheckSheet`: responsive triage queue with verbatim `<mark>` quotes, zero fake AI
//    percentage scores, role switcher, keyboard shortcuts (`J/K/Y/N/U/Z`), and undo stack.

import type { EchoChannelId } from "@pol/contract/svc/echo";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import { CAT_MAX, type EchoEventReport, type EchoMentionRole, type EchoVerdict } from "../model.ts";
import type { EchoProps } from "./face.ts";
import { ALL_CHANNEL_IDS, CHANNEL_GROUP_LABELS, defaultTermsOf, PLATFORM_NAMES } from "./lib/ev.ts";
import { dayBadgeText, MetricChips, PlatformPill, QuoteHighlight, RolePill } from "./parts.tsx";

function splitLinesOrCommas(raw: string): string[] {
  return raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function SeedAndListenSheet(props: EchoProps & { readonly report: EchoEventReport }): ReactNode {
  const { useEcho, saveSeed, suggest, listen, go, toast, t, report } = props;
  const steward = useEcho((s) => s.steward);
  const allEvents = useEcho((s) => s.events);
  const svc = useEcho((s) => s.service);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);

  const { event, seed } = report;
  const closeHref = `/echo/e/${encodeURIComponent(event.id)}`;

  const [cat, setCat] = useState(seed.cat);
  const [tagsText, setTagsText] = useState(() => (seed.tags.length > 0 ? seed.tags : defaultTermsOf(event, allEvents)).join("\n"));
  const [accountsText, setAccountsText] = useState(() => seed.accounts.join(", "));
  const [linksText, setLinksText] = useState(() => seed.links.join("\n"));
  const [queriesText, setQueriesText] = useState(() => seed.queries.join("\n"));
  const [selectedChannels, setSelectedChannels] = useState<readonly string[]>(() =>
    seed.sources.length > 0 ? seed.sources : ["bsky", "hn", "github", "mastodon", "reddit"],
  );
  const [maxCalls, setMaxCalls] = useState<number>(svc?.caps.run ?? 30);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [err, setErr] = useState("");

  const buildSeed = () => ({
    cat: cat.trim().slice(0, CAT_MAX),
    tags: splitLinesOrCommas(tagsText),
    accounts: splitLinesOrCommas(accountsText).map((a) => a.replace(/^@/, "")),
    links: splitLinesOrCommas(linksText),
    queries: splitLinesOrCommas(queriesText),
    sources: selectedChannels,
  });

  const onSaveOnly = (): void => {
    setBusy(true);
    setErr("");
    void saveSeed(event.id, buildSeed())
      .then(() => {
        toast(t("已保存本场传播种子"));
        go(closeHref);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const onSuggest = (): void => {
    setSuggesting(true);
    setErr("");
    void suggest(event.id, splitLinesOrCommas(tagsText))
      .then((qs) => {
        setQueriesText(qs.join("\n"));
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setSuggesting(false));
  };

  const onStartListen = (): void => {
    setBusy(true);
    setErr("");
    void listen(event.id, buildSeed(), maxCalls)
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

  const channelList =
    svc?.channels && svc.channels.length > 0
      ? svc.channels
      : ALL_CHANNEL_IDS.map((id) => ({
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

  const groups: ("open" | "global" | "cn" | "web")[] = ["open", "global", "cn", "web"];

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go(closeHref);
      }}
      title={steward ? t("传播种子与多渠道检索") : t("本场传播种子")}
      description={t("填写活动类别、话题标签、讲者账号与外链，提升反链归因与检索准确度。")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn" disabled={busy} onClick={onSaveOnly}>
            {t("保存种子")}
          </button>
          {steward && svcAvailable && event.scope !== "link" ? (
            <button type="button" className="ec-btn primary" disabled={busy || selectedChannels.length === 0} onClick={onStartListen}>
              {busy ? t("启动中…") : t("开始检索（上限 {n} 次调用）", { n: maxCalls })}
            </button>
          ) : null}
        </div>
      }
    >
      <div className="ec-form">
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

        <label className="ec-field">
          <span>{t("核心话题词 / 标签（每行或逗号分隔）")}</span>
          <textarea
            className="ec-textarea"
            rows={3}
            value={tagsText}
            onChange={(ev) => setTagsText(ev.target.value)}
            placeholder={t("例如：Zuzalu 清迈、Zu 协议工作坊")}
          />
        </label>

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
                        const label = PLATFORM_NAMES[ch.id as EchoChannelId] ?? ch.id;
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

export function CheckSheet(props: EchoProps & { readonly report: EchoEventReport }): ReactNode {
  const { judge, keys: listenKeys, go, toast, t, report } = props;
  const closeHref = `/echo/e/${encodeURIComponent(report.event.id)}`;

  const [tab, setTab] = useState<"pending" | "confirmed" | "excluded">("pending");
  const [cursor, setCursor] = useState(0);
  const [undoStack, setUndoStack] = useState<readonly UndoEntry[]>([]);
  const [err, setErr] = useState("");

  const list =
    tab === "pending" ? report.pending : tab === "confirmed" ? report.confirmed : report.mentions.filter((m) => m.verdict === "n");

  const safeCursor = list.length === 0 ? 0 : Math.min(cursor, list.length - 1);
  const activeItem = list[safeCursor];

  const applyVerdict = (targetKeys: readonly string[], v: EchoVerdict, role?: EchoMentionRole): void => {
    if (targetKeys.length === 0) return;
    const first = report.mentions.find((m) => m.key === targetKeys[0]);
    if (first) {
      setUndoStack((prev) => [...prev.slice(-19), { keys: targetKeys, prevVerdict: first.verdict, prevRole: first.role }]);
    }
    setErr("");
    void judge(report.event.id, targetKeys, v, role).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };

  const undoLast = (): void => {
    const last = undoStack.at(-1);
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    void judge(report.event.id, last.keys, last.prevVerdict, last.prevRole)
      .then(() => toast(t("已撤销上一步审核")))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  };

  useEffect(() => {
    return listenKeys((ev) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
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
      description={t("核对原文片段是否确实指向本场活动；支持键盘 J/K 切换、Y 确认、N 排除、Z 撤销。")}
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
          {t("待确认 ({n})", { n: report.pending.length })}
        </button>
        <button
          type="button"
          className={`ec-chip${tab === "confirmed" ? " on" : ""}`}
          onClick={() => {
            setTab("confirmed");
            setCursor(0);
          }}
        >
          {t("已确认 ({n})", { n: report.confirmed.length })}
        </button>
        <button
          type="button"
          className={`ec-chip${tab === "excluded" ? " on" : ""}`}
          onClick={() => {
            setTab("excluded");
            setCursor(0);
          }}
        >
          {t("已排除 ({n})", { n: report.excludedCount })}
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
                  <RolePill role={m.role} t={t} />
                  {m.author ? <span className="ec-ev-author">@{m.author}</span> : null}
                  <span className="ec-muted">{dayBadgeText(m.day, t)}</span>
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
                    onChange={(ev) => applyVerdict([m.key], m.verdict, ev.target.value as EchoMentionRole)}
                  >
                    <option value="person">{t("独立参与者")}</option>
                    <option value="org">{t("媒体与机构")}</option>
                    <option value="own">{t("官方发布")}</option>
                  </select>
                  <button
                    type="button"
                    className={`ec-btn small${m.verdict === "y" ? " primary" : ""}`}
                    onClick={() => applyVerdict([m.key], "y")}
                  >
                    {t("关于本场 (Y)")}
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
