import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlazaConfig, PlazaEvent, PlazaRule, RuleKind, ShowcaseEvent, ShowcasePhoto } from "../model.ts";
import { CHECK_ICON, CLOSE_ICON, DOWN_ICON, UP_ICON } from "./icons.tsx";
import { type PlazaFace, type PlazaProps, splitShowcase } from "./page.tsx";
import { discoverPresets, matchesClientRule, rulesOf, slugRuleId } from "./rules.ts";
import { inClientMaterialLibrary, isRulePresentable, scenePhotosOf, searchPlazaLibrary } from "./search.ts";
import type { PlazaStoreProps } from "./store.ts";
import { wall, wallFmt } from "./when.ts";

type T = PlazaProps["t"];
type UseFile = PlazaProps["useFile"];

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
  if (kind === "organizer") return t("Series");
  if (kind === "resident" || kind === "person") return t("Person");
  if (kind === "group") return t("Group");
  if (kind === "tag") return t("Tag");
  return t("Theme");
}

function CandPhotoStrip({
  ev,
  photos,
  busy,
  useFile,
  onChoose,
  t,
}: {
  readonly ev: ShowcaseEvent;
  readonly photos: readonly ShowcasePhoto[];
  readonly busy: boolean;
  readonly useFile: UseFile;
  readonly onChoose: (photo: ShowcasePhoto) => void;
  readonly t: T;
}): ReactNode {
  const leadCid = ev.photos[0]?.cid ?? "";
  return (
    <div className="pz-cand-strip">
      {photos.slice(0, 8).map((p, idx) => {
        const active = p.cid !== "" && p.cid === leadCid;
        return (
          <button
            key={p.id}
            type="button"
            className={active ? "pz-strip-pic on" : "pz-strip-pic"}
            disabled={busy}
            onClick={() => onChoose(p)}
            aria-label={`${ev.title || t("Untitled event")} · ${t("Set as Cover")} ${idx + 1}`}
          >
            <ThumbImg photo={p} useFile={useFile} />
          </button>
        );
      })}
    </div>
  );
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
  useStore,
  actions,
  t,
}: PlazaStoreProps & {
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
  const section = useStore((s) => s.pickSection);
  const query = useStore((s) => s.pickQuery);
  const tab = useStore((s) => s.pickTab);
  const [addingRule, setAddingRule] = useState(false);
  const ruleDraft = useStore((s) => s.ruleDraft);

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
  const activeRulesCount = useMemo(() => rules.filter((r) => r.on).length, [rules]);
  const includePosters = config.media === "covers";

  const { heroes } = useMemo(() => splitShowcase(events, rules, now), [events, rules, now]);

  const pinnedList = useMemo(
    () =>
      events
        .filter((e) => e.pinned)
        .sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0) || b.start - a.start || (a.id < b.id ? -1 : 1))
        .slice(0, 3),
    [events],
  );

  const presets = useMemo(
    () => (addingRule ? discoverPresets(events, coming, rules, t("Hosted by individuals")) : []),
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

  const draftHits = useMemo(
    () => (draftRule ? events.filter((e) => isRulePresentable(e, includePosters) && matchesClientRule(e, draftRule)).length : 0),
    [events, draftRule, includePosters],
  );

  const hasQuery = query.trim() !== "";
  const searchResult = useMemo(() => searchPlazaLibrary(events, query, 12), [events, query]);

  const filtered = useMemo(() => {
    const anyLibrary = events.some(inClientMaterialLibrary);
    const base = events.filter((e) => {
      if (hasQuery && !searchResult.matchedIds.has(e.id)) return false;
      if (tab === "shown" && !(e.shown && startedAt(e, now))) return false;
      if (tab === "hidden" && e.explicit !== "hidden" && e.explicit !== "series-hidden") return false;
      return true;
    });
    if (tab === "library" && anyLibrary) {
      const libOnly = base.filter(inClientMaterialLibrary);
      return libOnly.length > 0 || !hasQuery ? libOnly : base;
    }
    return base;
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
    actions.setRuleDraft("");
    setAddingRule(false);
  };

  return (
    <aside className="pz-pick" aria-label={t("Set Up Plaza")}>
      <header className="pz-pick-head">
        <h2>{t("Set Up Plaza")}</h2>
        <button type="button" className="pz-x" onClick={close} aria-label={t("Close")}>
          {CLOSE_ICON}
        </button>
      </header>

      <nav className="pz-pick-tabs" aria-label={t("Set Up Plaza")}>
        <button type="button" className={section === "library" ? "on" : ""} onClick={() => actions.setPickSection("library")}>
          <span>{t("Event Library")}</span>
        </button>
        <button type="button" className={section === "hero" ? "on" : ""} onClick={() => actions.setPickSection("hero")}>
          <span>{`${t("Top 3")} (${heroes.length}/3)`}</span>
        </button>
        <button type="button" className={section === "rules" ? "on" : ""} onClick={() => actions.setPickSection("rules")}>
          <span>{`${t("Theme order")} (${activeRulesCount})`}</span>
        </button>
      </nav>

      <div className="pz-pick-scroll">
        {section === "hero" ? (
          <section className="pz-pins-box">
            <div className="pz-hero-slots">
              {[0, 1, 2].map((slotIdx) => {
                const ev = heroes[slotIdx];
                if (!ev) return null;
                const cover = ev.photos[0];
                const scenePhotos = scenePhotosOf(ev);
                const pinIdx = pinnedList.findIndex((p) => p.id === ev.id);
                return (
                  <article key={ev.id} className="pz-slot-card">
                    <div className="pz-slot-head">
                      <span className="pz-pin-rank">{slotIdx + 1}</span>
                      <span className="pz-slot-tag">{ev.pinned ? t("Pinned") : t("Filled automatically")}</span>
                      <span className="pz-pin-acts">
                        {ev.pinned ? (
                          <>
                            <button
                              type="button"
                              className="pz-icon-btn"
                              disabled={busy || pinIdx <= 0}
                              onClick={() => void run(() => movePin(ev.id, -1))}
                              aria-label={t("Move Up")}
                            >
                              {UP_ICON}
                            </button>
                            <button
                              type="button"
                              className="pz-icon-btn"
                              disabled={busy || pinIdx < 0 || pinIdx >= pinnedList.length - 1}
                              onClick={() => void run(() => movePin(ev.id, 1))}
                              aria-label={t("Move Down")}
                            >
                              {DOWN_ICON}
                            </button>
                            <button type="button" className="pz-mini-btn" disabled={busy} onClick={() => void run(() => pin(ev.id, false))}>
                              {t("Remove")}
                            </button>
                          </>
                        ) : (
                          <button type="button" className="pz-mini-btn" disabled={busy} onClick={() => void run(() => pin(ev.id, true))}>
                            {t("Pin to Top")}
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="pz-slot-body">
                      <span className="pz-slot-th">{cover ? <ThumbImg photo={cover} useFile={useFile} /> : null}</span>
                      <div className="pz-slot-info">
                        <b dir="auto">{ev.title || t("Untitled event")}</b>
                        <small>{[mdOf(ev), ev.place].filter(Boolean).join(" · ")}</small>
                      </div>
                    </div>
                    {scenePhotos.length > 1 ? (
                      <CandPhotoStrip
                        ev={ev}
                        photos={scenePhotos}
                        busy={busy}
                        useFile={useFile}
                        onChoose={(p) => choosePhotoCover(ev, p)}
                        t={t}
                      />
                    ) : null}
                  </article>
                );
              })}
            </div>
          </section>
        ) : null}

        {section === "rules" ? (
          <section className="pz-rules-box">
            <div className="pz-rules-head">
              <p className="pz-rules-note">{t("Themes that are on appear first in Events and add filters.")}</p>
              <button type="button" className="pz-mini-btn" disabled={busy} onClick={() => setAddingRule((v) => !v)}>
                {addingRule ? t("Done") : t("Add Rule")}
              </button>
            </div>

            {addingRule ? (
              <div className="pz-rule-add">
                <div className="pz-rule-form">
                  <input
                    type="text"
                    className="pz-search"
                    value={ruleDraft}
                    onChange={(ev) => actions.setRuleDraft(ev.target.value)}
                    placeholder={t("Theme or host name")}
                    aria-label={t("Theme or host name")}
                  />
                  <Button variant="primary" disabled={busy || !draftRule} onClick={() => draftRule && addRule(draftRule)}>
                    <span>
                      {draftRule
                        ? `${t("Add")} (${t("{n, plural, one {# event can show} other {# events can show}}", { n: draftHits })})`
                        : t("Add")}
                    </span>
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
                  const hits = events.filter((e) => isRulePresentable(e, includePosters) && matchesClientRule(e, r)).length;
                  return (
                    <li key={r.id} className={r.on ? "" : "off"}>
                      <span className="pz-rule-kind">{ruleKindLabel(r.kind, t)}</span>
                      <span className="pz-rule-main">
                        <b dir="auto">{r.label}</b>
                        <small>{t("{n, plural, one {# event can show} other {# events can show}}", { n: hits })}</small>
                      </span>
                      <span className="pz-pin-acts">
                        <button
                          type="button"
                          className="pz-icon-btn"
                          disabled={busy || i === 0}
                          onClick={() => moveRule(i, -1)}
                          aria-label={t("Move Up")}
                        >
                          {UP_ICON}
                        </button>
                        <button
                          type="button"
                          className="pz-icon-btn"
                          disabled={busy || i === rules.length - 1}
                          onClick={() => moveRule(i, 1)}
                          aria-label={t("Move Down")}
                        >
                          {DOWN_ICON}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={r.on}
                          className={r.on ? "pz-switch on" : "pz-switch"}
                          disabled={busy}
                          onClick={() => toggleRule(r.id)}
                        >
                          <span className="pz-switch-dot" />
                          <span>{r.on ? t("On") : t("Off")}</span>
                        </button>
                        <button
                          type="button"
                          className="pz-icon-btn"
                          disabled={busy}
                          onClick={() => removeRule(r.id)}
                          aria-label={t("Delete")}
                        >
                          {CLOSE_ICON}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        ) : null}

        {section === "library" ? (
          <>
            <section className="pz-lib-box">
              <div className="pz-lib-controls">
                <input
                  type="search"
                  className="pz-search"
                  value={query}
                  onChange={(ev) => actions.setPickQuery(ev.target.value)}
                  placeholder={t("Search items, speakers or events")}
                  aria-label={t("Search events")}
                />
                <div className="pz-filter-row">
                  {(
                    [
                      ["library", t("Items")],
                      ["shown", t("Showing")],
                      ["all", t("All events")],
                      ["hidden", t("Hidden")],
                    ] as const
                  ).map(([id, label]) => (
                    <button key={id} type="button" className={tab === id ? "pz-ftab on" : "pz-ftab"} onClick={() => actions.setPickTab(id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {hasQuery && searchResult.matchedPhotos.length > 0 ? (
                <div className="pz-mat-wrap">
                  <span className="pz-mat-hint">{t("Select to set as cover and show")}</span>
                  <div className="pz-mat-grid">
                    {searchResult.matchedPhotos.map(({ event, photo }) => {
                      const isLead = event.photos[0]?.cid === photo.cid && event.shown && startedAt(event, now);
                      return (
                        <button
                          key={`${event.id}:${photo.cid}`}
                          type="button"
                          className={isLead ? "pz-mat-card on" : "pz-mat-card"}
                          disabled={busy}
                          onClick={() => choosePhotoCover(event, photo)}
                          aria-label={`${event.title || t("Untitled event")} · ${t("Set as Cover")}`}
                        >
                          <ThumbImg photo={photo} useFile={useFile} />
                          <span className="pz-mat-scrim" dir="auto">
                            {event.title || t("Untitled event")}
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
                    const scenePhotos = scenePhotosOf(e);
                    const countLabel =
                      (e.realPhotos ?? 0) > 0
                        ? t("{n, plural, one {# photo} other {# photos}}", { n: e.realPhotos ?? 0 })
                        : e.count > 0
                          ? t("{n, plural, one {# item} other {# items}}", { n: e.count })
                          : t("Calendar posters only");
                    const metaParts = [mdOf(e), e.organizer ?? "", countLabel].filter(Boolean);
                    return (
                      <li key={e.id}>
                        <div className="pz-cand-main">
                          <span className="pz-th">{cover ? <ThumbImg photo={cover} useFile={useFile} /> : null}</span>
                          <span className="pz-ct">
                            <b dir="auto">{e.title || t("Untitled event")}</b>
                            <small>{metaParts.join(" · ")}</small>
                            {hit ? (
                              <small className="pz-hit" dir="auto">
                                {t("Match: {hit}", { hit })}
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
                                <span>{e.pinned ? t("Pinned") : t("Pin")}</span>
                              </Button>
                            ) : null}
                            <Button
                              variant={isShown ? "primary" : "secondary"}
                              aria-pressed={isShown}
                              disabled={busy}
                              onClick={() => void run(() => show(e.id, !isShown, isShown))}
                            >
                              {isShown ? CHECK_ICON : null}
                              <span>{isShown ? t("Showing") : t("Show")}</span>
                            </Button>
                          </span>
                        </div>
                        {scenePhotos.length > 1 ? (
                          <CandPhotoStrip
                            ev={e}
                            photos={scenePhotos}
                            busy={busy}
                            useFile={useFile}
                            onChoose={(p) => choosePhotoCover(e, p)}
                            t={t}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="pz-empty">{events.length > 0 ? t("No matching events") : t("No items from this city’s events yet")}</p>
              )}
            </section>

            <details className="pz-more-cfg">
              <summary>{t("Layout and Inclusion Settings")}</summary>
              <div className="pz-cfg-box">
                <div className="pz-cfg-row">
                  <span className="pz-cfg-label">{t("Display")}</span>
                  <div className="pz-seg">
                    <button
                      type="button"
                      className={config.mode === "smart" ? "on" : ""}
                      disabled={busy}
                      onClick={() => void run(() => configure({ mode: "smart" }))}
                    >
                      {t("Automatic")}
                    </button>
                    <button
                      type="button"
                      className={config.mode === "manual" ? "on" : ""}
                      disabled={busy}
                      onClick={() => void run(() => configure({ mode: "manual" }))}
                    >
                      {t("Manual")}
                    </button>
                  </div>
                </div>

                {config.mode === "smart" ? (
                  <div className="pz-cfg-row">
                    <span className="pz-cfg-label">{t("Include automatically")}</span>
                    <div className="pz-seg">
                      <button
                        type="button"
                        className={config.media === "photos" ? "on" : ""}
                        disabled={busy}
                        onClick={() => void run(() => configure({ media: "photos" }))}
                      >
                        {t("Items only")}
                      </button>
                      <button
                        type="button"
                        className={config.media === "covers" ? "on" : ""}
                        disabled={busy}
                        onClick={() => void run(() => configure({ media: "covers" }))}
                      >
                        {t("Include calendar posters")}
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
                    <span>{t("Group recurring events")}</span>
                  </button>
                  <button
                    type="button"
                    className={config.showStats ? "pz-tog on" : "pz-tog"}
                    aria-pressed={config.showStats}
                    disabled={busy}
                    onClick={() => void run(() => configure({ showStats: !config.showStats }))}
                  >
                    {config.showStats ? CHECK_ICON : null}
                    <span>{t("Numbers")}</span>
                  </button>
                  <button
                    type="button"
                    className={config.showResidents ? "pz-tog on" : "pz-tog"}
                    aria-pressed={config.showResidents}
                    disabled={busy}
                    onClick={() => void run(() => configure({ showResidents: !config.showResidents }))}
                  >
                    {config.showResidents ? CHECK_ICON : null}
                    <span>{t("Resident scholars")}</span>
                  </button>
                  <button
                    type="button"
                    className={config.showSoon ? "pz-tog on" : "pz-tog"}
                    aria-pressed={config.showSoon}
                    disabled={busy}
                    onClick={() => void run(() => configure({ showSoon: !config.showSoon }))}
                  >
                    {config.showSoon ? CHECK_ICON : null}
                    <span>{t("Upcoming")}</span>
                  </button>
                </div>
              </div>
            </details>
          </>
        ) : null}
      </div>
    </aside>
  );
}
