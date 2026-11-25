// `/plaza/pick` configuration drawer: lets coordinators and curators set top
// Bento order, configure & reorder topic/organizer/personal priority rules,
// browse/search the Activity Material Library (co-occurring speakers, talks,
// decks, notes, and scene photos), pick covers in 1 click, and show/hide events.

import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlazaConfig, PlazaEvent, PlazaRule, RuleKind, ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { CHECK_ICON, CLOSE_ICON, DOWN_ICON, UP_ICON } from "./icons.tsx";
import type { PlazaFace, PlazaProps } from "./page.tsx";
import { discoverPresets, matchesClientRule, rulesOf, slugRuleId } from "./rules.ts";
import { collectArchivePhotos, inClientMaterialLibrary, searchPlazaLibrary } from "./search.ts";
import { wall, wallFmt } from "./when.ts";

type T = PlazaProps["t"];
type UseFile = PlazaProps["useFile"];
type CandFilter = "library" | "photos" | "shown" | "all" | "hidden";

const mdOf = (e: { readonly start: number; readonly tz: string }): string =>
  wallFmt(wall(e.start, e.tz), { month: "short", day: "numeric" });

const startedAt = (e: ShowcaseEvent, now: number): boolean =>
  e.pinned || e.explicit === "shown" || e.state === "live" || e.state === "ended" || e.start <= now;

const isStageReady = (e: ShowcaseEvent): boolean =>
  e.photos.length > 0 || (e.materials ?? []).some((m) => m.kind === "audio" || m.kind === "deck");

function ThumbImg({ photo, useFile }: { readonly photo: ShowcasePhoto; readonly useFile: UseFile }): ReactNode {
  const blobUrl = useFile(photo.cid || "none", photo.mime || "image/jpeg");
  const src = photo.cid ? blobUrl : photo.url || undefined;
  return src ? <img alt="" loading="lazy" draggable={false} src={src} /> : null;
}

function ruleKindLabel(kind: RuleKind, t: T): string {
  if (kind === "organizer") return t("栏目");
  if (kind === "resident" || kind === "person") return t("个人");
  if (kind === "group") return t("群组");
  if (kind === "tag") return t("标签");
  return t("主题");
}

export function Pick({
  events,
  coming,
  config,
  now,
  show,
  pin,
  movePin,
  setCover,
  configure,
  close,
  onEscape,
  useFile,
  t,
}: {
  readonly events: readonly ShowcaseEvent[];
  readonly coming: readonly PlazaEvent[];
  readonly config: PlazaConfig;
  readonly now: number;
  readonly show: PlazaFace["show"];
  readonly pin: PlazaFace["pin"];
  readonly movePin: PlazaFace["movePin"];
  readonly setCover?: PlazaFace["setCover"];
  readonly configure: PlazaFace["configure"];
  readonly close: () => void;
  readonly onEscape: PlazaFace["onEscape"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<CandFilter>("library");
  const [addingRule, setAddingRule] = useState(false);
  const [ruleDraft, setRuleDraft] = useState("");

  const shut = useRef(close);
  shut.current = close;
  const leave = useCallback(() => shut.current(), []);
  useEffect(() => onEscape(leave), [onEscape, leave]);

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const rules = useMemo(() => rulesOf(config), [config]);

  const presets = useMemo(
    () => (addingRule ? discoverPresets(events, coming, rules, t("个人发起")) : []),
    [addingRule, events, coming, rules, t],
  );

  const draftRule = useMemo((): PlazaRule | null => {
    const trimmed = ruleDraft.trim();
    if (!trimmed) return null;
    return {
      id: slugRuleId("topic", trimmed),
      label: trimmed,
      kind: "topic",
      value: trimmed,
      on: true,
    };
  }, [ruleDraft]);

  const draftHits = useMemo(() => (draftRule ? events.filter((e) => matchesClientRule(e, draftRule)).length : 0), [events, draftRule]);

  const pinnedList = useMemo(
    () =>
      events.filter((e) => e.pinned).sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0) || b.start - a.start || (a.id < b.id ? -1 : 1)),
    [events],
  );

  const hasQuery = query.trim() !== "";
  const searchResult = useMemo(() => searchPlazaLibrary(events, query, tab === "photos" ? 24 : 12), [events, query, tab]);

  const photoGridItems = useMemo(() => {
    if (hasQuery) return searchResult.matchedPhotos;
    if (tab === "photos") return collectArchivePhotos(events, 24);
    return [];
  }, [events, hasQuery, searchResult, tab]);

  const filtered = useMemo(() => {
    if (tab === "photos" && !hasQuery) return [];
    const anyLibrary = events.some(inClientMaterialLibrary);
    return events.filter((e) => {
      if (hasQuery) return searchResult.matchedIds.has(e.id);
      if (tab === "library" && anyLibrary && !inClientMaterialLibrary(e)) return false;
      if (tab === "shown" && !(e.shown && startedAt(e, now))) return false;
      if (tab === "hidden" && e.explicit !== "hidden" && e.explicit !== "series-hidden") return false;
      return true;
    });
  }, [events, hasQuery, searchResult, tab, now]);

  const choosePhotoCover = (ev: ShowcaseEvent, photo: ShowcasePhoto): void => {
    const coverKey = photo.cid || photo.url || photo.id;
    const isShown = ev.shown && startedAt(ev, now);
    void run(async () => {
      if (setCover) await setCover(ev.id, coverKey);
      if (!isShown || ev.explicit === "hidden" || ev.explicit === "series-hidden") {
        await show(ev.id, true);
      }
    });
  };

  const updateRules = (next: readonly PlazaRule[]): void => {
    void run(() => configure({ rules: next }));
  };

  const toggleRule = (id: string): void => {
    updateRules(rules.map((r) => (r.id === id ? { ...r, on: !r.on } : r)));
  };

  const moveRule = (idx: number, dir: -1 | 1): void => {
    const swap = idx + dir;
    if (idx < 0 || swap < 0 || swap >= rules.length) return;
    const copy = [...rules];
    const [item] = copy.splice(idx, 1);
    if (!item) return;
    copy.splice(swap, 0, item);
    updateRules(copy);
  };

  const removeRule = (id: string): void => {
    updateRules(rules.filter((r) => r.id !== id));
  };

  const addRule = (rule: PlazaRule): void => {
    const dedupId = rules.some((r) => r.id === rule.id) ? `${rule.id}-${rules.length + 1}` : rule.id;
    updateRules([{ ...rule, id: dedupId, on: true }, ...rules].slice(0, 24));
    setRuleDraft("");
    setAddingRule(false);
  };

  return (
    <aside className="pz-pick" aria-label={t("配置广场")}>
      <header className="pz-pick-head">
        <h2>{t("配置广场")}</h2>
        <button type="button" className="pz-x" onClick={close} aria-label={t("关闭")}>
          {CLOSE_ICON}
        </button>
      </header>

      <div className="pz-pick-scroll">
        {/* 1. Automation & Section Rules */}
        <section className="pz-cfg-box">
          <div className="pz-cfg-row">
            <span className="pz-cfg-label">{t("呈现方式")}</span>
            <div className="pz-seg">
              <button
                type="button"
                className={config.mode === "smart" ? "on" : ""}
                disabled={busy}
                onClick={() => void run(() => configure({ mode: "smart" }))}
              >
                {t("智能自动")}
              </button>
              <button
                type="button"
                className={config.mode === "manual" ? "on" : ""}
                disabled={busy}
                onClick={() => void run(() => configure({ mode: "manual" }))}
              >
                {t("纯手动")}
              </button>
            </div>
          </div>

          {config.mode === "smart" ? (
            <div className="pz-cfg-row">
              <span className="pz-cfg-label">{t("自动收录")}</span>
              <div className="pz-seg">
                <button
                  type="button"
                  className={config.media === "photos" ? "on" : ""}
                  disabled={busy}
                  onClick={() => void run(() => configure({ media: "photos" }))}
                >
                  {t("仅素材库")}
                </button>
                <button
                  type="button"
                  className={config.media === "covers" ? "on" : ""}
                  disabled={busy}
                  onClick={() => void run(() => configure({ media: "covers" }))}
                >
                  {t("含日历海报")}
                </button>
              </div>
            </div>
          ) : null}

          <div className="pz-cfg-toggles">
            <button
              type="button"
              className={config.dedup ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.dedup}
              disabled={busy}
              onClick={() => void run(() => configure({ dedup: !config.dedup }))}
            >
              {config.dedup ? CHECK_ICON : null}
              <span>{t("折叠重复例会")}</span>
            </button>
            <button
              type="button"
              className={config.showStats ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.showStats}
              disabled={busy}
              onClick={() => void run(() => configure({ showStats: !config.showStats }))}
            >
              {config.showStats ? CHECK_ICON : null}
              <span>{t("规模数字")}</span>
            </button>
            <button
              type="button"
              className={config.showResidents ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.showResidents}
              disabled={busy}
              onClick={() => void run(() => configure({ showResidents: !config.showResidents }))}
            >
              {config.showResidents ? CHECK_ICON : null}
              <span>{t("驻地学者")}</span>
            </button>
            <button
              type="button"
              className={config.showSoon ? "pz-tog on" : "pz-tog"}
              aria-pressed={config.showSoon}
              disabled={busy}
              onClick={() => void run(() => configure({ showSoon: !config.showSoon }))}
            >
              {config.showSoon ? CHECK_ICON : null}
              <span>{t("近期日程")}</span>
            </button>
          </div>
        </section>

        {/* 2. Pinned Top Bento Order */}
        {pinnedList.length > 0 ? (
          <section className="pz-pins-box">
            <h3>{t("首屏置顶")}</h3>
            <ul className="pz-pins-list">
              {pinnedList.map((e, i) => (
                <li key={e.id}>
                  <span className="pz-pin-rank">{i + 1}</span>
                  <span className="pz-pin-name" dir="auto">
                    {e.title || t("未命名活动")}
                  </span>
                  <span className="pz-pin-acts">
                    <button
                      type="button"
                      className="pz-icon-btn"
                      disabled={busy || i === 0}
                      onClick={() => void run(() => movePin(e.id, -1))}
                      aria-label={t("上移")}
                    >
                      {UP_ICON}
                    </button>
                    <button
                      type="button"
                      className="pz-icon-btn"
                      disabled={busy || i === pinnedList.length - 1}
                      onClick={() => void run(() => movePin(e.id, 1))}
                      aria-label={t("下移")}
                    >
                      {DOWN_ICON}
                    </button>
                    <button type="button" className="pz-mini-btn" disabled={busy} onClick={() => void run(() => pin(e.id, false))}>
                      {t("移出")}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* 3. Configurable Topic / Organizer / Personal Priority Rules */}
        <section className="pz-rules-box">
          <div className="pz-rules-head">
            <h3>{t("主题排序")}</h3>
            <button type="button" className="pz-mini-btn" disabled={busy} onClick={() => setAddingRule((v) => !v)}>
              {addingRule ? t("收起") : t("添加规则")}
            </button>
          </div>

          {addingRule ? (
            <div className="pz-rule-add">
              <div className="pz-rule-form">
                <input
                  type="text"
                  className="pz-search"
                  value={ruleDraft}
                  onChange={(ev) => setRuleDraft(ev.target.value)}
                  placeholder={t("输入主题词或主办名…")}
                  aria-label={t("输入主题词或主办名…")}
                />
                <Button variant="primary" disabled={busy || !draftRule} onClick={() => draftRule && addRule(draftRule)}>
                  <span>{draftRule ? `${t("添加")} (${t("{n} 场", { n: draftHits })})` : t("添加")}</span>
                </Button>
              </div>
              {presets.length > 0 ? (
                <div className="pz-preset-chips">
                  {presets.map((p) => (
                    <button key={p.id} type="button" className="pz-tog" disabled={busy} onClick={() => addRule(p)}>
                      <span>{`${ruleKindLabel(p.kind, t)} · ${p.label}`}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {rules.length > 0 ? (
            <ul className="pz-pins-list pz-rules-list">
              {rules.map((r, i) => {
                const hits = events.filter((e) => matchesClientRule(e, r)).length;
                return (
                  <li key={r.id} className={r.on ? "" : "off"}>
                    <span className="pz-rule-kind">{ruleKindLabel(r.kind, t)}</span>
                    <span className="pz-rule-main">
                      <b dir="auto">{r.label}</b>
                      <small>{t("{n} 场", { n: hits })}</small>
                    </span>
                    <span className="pz-pin-acts">
                      <button
                        type="button"
                        className="pz-icon-btn"
                        disabled={busy || i === 0}
                        onClick={() => moveRule(i, -1)}
                        aria-label={t("上移")}
                      >
                        {UP_ICON}
                      </button>
                      <button
                        type="button"
                        className="pz-icon-btn"
                        disabled={busy || i === rules.length - 1}
                        onClick={() => moveRule(i, 1)}
                        aria-label={t("下移")}
                      >
                        {DOWN_ICON}
                      </button>
                      <button
                        type="button"
                        className={r.on ? "pz-mini-btn on" : "pz-mini-btn"}
                        aria-pressed={r.on}
                        disabled={busy}
                        onClick={() => toggleRule(r.id)}
                      >
                        {r.on ? t("启用") : t("暂停")}
                      </button>
                      <button type="button" className="pz-icon-btn" disabled={busy} onClick={() => removeRule(r.id)} aria-label={t("删除")}>
                        {CLOSE_ICON}
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        {/* 4. Material-Library-First Search & Visual Cover Picker */}
        <section className="pz-lib-box">
          <div className="pz-lib-controls">
            <input
              type="search"
              className="pz-search"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
              placeholder={t("搜索素材、讲者或活动…")}
              aria-label={t("搜索活动")}
            />
            <div className="pz-filter-row">
              {(
                [
                  ["library", t("素材库")],
                  ["photos", t("实拍图")],
                  ["shown", t("已呈现")],
                  ["all", t("全部活动")],
                  ["hidden", t("已隐藏")],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" className={tab === id ? "pz-ftab on" : "pz-ftab"} onClick={() => setTab(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {photoGridItems.length > 0 ? (
            <div className="pz-mat-wrap">
              <span className="pz-mat-hint">{t("点击设为封面并呈现")}</span>
              <div className="pz-mat-grid">
                {photoGridItems.map(({ event, photo }) => {
                  const isLead = event.photos[0]?.cid === photo.cid && event.shown && startedAt(event, now);
                  return (
                    <button
                      key={`${event.id}:${photo.cid}`}
                      type="button"
                      className={isLead ? "pz-mat-card on" : "pz-mat-card"}
                      disabled={busy}
                      onClick={() => choosePhotoCover(event, photo)}
                      aria-label={`${event.title || t("未命名活动")} · ${t("设为封面")}`}
                    >
                      <ThumbImg photo={photo} useFile={useFile} />
                      <span className="pz-mat-scrim" dir="auto">
                        {event.title || t("未命名活动")}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {filtered.length > 0 ? (
            <ul className="pz-cands">
              {filtered.map((e) => {
                const cover = e.photos[0];
                const isShown = e.shown && startedAt(e, now);
                const hit = hasQuery ? searchResult.hitReasons.get(e.id) : undefined;
                const metaParts = [
                  mdOf(e),
                  e.organizer ?? "",
                  (e.realPhotos ?? 0) > 0 ? t("{n} 张实拍", { n: e.realPhotos ?? 0 }) : t("{n} 件素材", { n: e.count || e.photos.length }),
                ].filter(Boolean);
                return (
                  <li key={e.id}>
                    <span className="pz-th">{cover ? <ThumbImg photo={cover} useFile={useFile} /> : null}</span>
                    <span className="pz-ct">
                      <b dir="auto">{e.title || t("未命名活动")}</b>
                      <small>{metaParts.join(" · ")}</small>
                      {hit ? (
                        <small className="pz-hit" dir="auto">
                          {t("命中：{hit}", { hit })}
                        </small>
                      ) : null}
                    </span>
                    <span className="pz-cand-acts">
                      {isStageReady(e) ? (
                        <Button
                          variant={e.pinned ? "primary" : "secondary"}
                          aria-pressed={e.pinned}
                          disabled={busy}
                          onClick={() => void run(() => pin(e.id, !e.pinned))}
                        >
                          <span>{e.pinned ? t("已置顶") : t("置顶")}</span>
                        </Button>
                      ) : null}
                      <Button
                        variant={isShown ? "primary" : "secondary"}
                        aria-pressed={isShown}
                        disabled={busy}
                        onClick={() => void run(() => show(e.id, !isShown, isShown))}
                      >
                        {isShown ? CHECK_ICON : null}
                        <span>{isShown ? t("已呈现") : t("呈现")}</span>
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : photoGridItems.length === 0 ? (
            <p className="pz-empty">{events.length > 0 ? t("没有匹配的活动") : t("本城的活动暂无素材")}</p>
          ) : null}
        </section>
      </div>
    </aside>
  );
}
