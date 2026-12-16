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
  type EchoWatchView,
} from "../model.ts";
import { ALL_CHANNEL_IDS, CHANNEL_GROUP_LABELS, defaultTermsOf, platformName, ymdLabel } from "./lib/ev.ts";
import type { EchoProps } from "./page.tsx";
import { CreatorIdentity, dayBadgeText, MetricChips, PlatformPill, QuoteHighlight, RolePill } from "./parts.tsx";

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
        : id === "farcaster" || id === "x" || id === "youtube" || id === "ins"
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
  const residents = useEcho((s) => s.residents);
  const [identity, setIdentity] = useState(watch.kind === "creator" ? (watch.did ?? "") : "");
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
        ...(identity ? { did: identity } : {}),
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
        toast(isCreator ? t("Saved creator watch settings.") : t("Seeds saved"));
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
        toast(t("Started searching across channels"));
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
      title={isCreator ? t("Creator Accounts & Search") : steward ? t("Seeds and multi-channel search") : t("This Event’s Seeds")}
      description={
        isCreator
          ? t("Manage this creator’s accounts, search terms and excluded words to separate their own posts from outside echoes.")
          : t("Add a category, hashtags, speaker handles and event links to make attribution and search more accurate.")
      }
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn" disabled={busy} onClick={onSaveOnly}>
            {isCreator ? t("Save Settings") : t("Save Seeds")}
          </button>
          {steward && svcAvailable && !isPrivateCalendarEvent ? (
            <button type="button" className="ec-btn primary" disabled={busy || selectedChannels.length === 0} onClick={onStartListen}>
              {busy ? t("Starting…") : t("Start Search (Up to {n} Calls)", { n: maxCalls })}
            </button>
          ) : null}
        </div>
      }
    >
      <div className="ec-form">
        {isCreator && steward ? <CreatorIdentity residents={residents} value={identity} onChange={setIdentity} t={t} /> : null}
        {!isCalendarEvent ? (
          <div className="ec-form-row">
            <label className="ec-field">
              <span>{isCreator ? t("Creator name") : t("Event name")}</span>
              <input type="text" className="ec-input" value={titleText} onChange={(ev) => setTitleText(ev.target.value)} />
            </label>
            {isCreator ? (
              <label className="ec-field">
                <span>{t("Role or focus")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={roleLabel}
                  onChange={(ev) => setRoleLabel(ev.target.value)}
                  placeholder={t("For example, Official community account, Anthropologist, Indie developer")}
                />
              </label>
            ) : (
              <label className="ec-field">
                <span>{t("Event category")}</span>
                <input
                  type="text"
                  className="ec-input"
                  maxLength={CAT_MAX}
                  value={cat}
                  onChange={(ev) => setCat(ev.target.value)}
                  placeholder={t("For example, Public Talk, Community Topic, Workshop")}
                />
              </label>
            )}
          </div>
        ) : (
          <label className="ec-field">
            <span>{t("Category (to compare with similar events at day 7)")}</span>
            <input
              type="text"
              className="ec-input"
              maxLength={CAT_MAX}
              value={cat}
              onChange={(ev) => setCat(ev.target.value)}
              placeholder={t("Workshop, salon, study group, hackathon")}
            />
          </label>
        )}

        {!isCalendarEvent ? (
          <label className="ec-field">
            <span>{isCreator ? t("Bio") : t("Background summary")}</span>
            <textarea className="ec-textarea" rows={2} value={aboutText} onChange={(ev) => setAboutText(ev.target.value)} />
          </label>
        ) : null}

        <label className="ec-field">
          <span>
            {isCreator
              ? t("Search terms for outside mentions (one per line or comma-separated)")
              : t("Key terms and hashtags (one per line or separated by commas)")}
          </span>
          <textarea
            className="ec-textarea"
            rows={3}
            value={tagsText}
            onChange={(ev) => setTagsText(ev.target.value)}
            placeholder={t("Zuzalu Chiang Mai, Zu Protocol Workshop")}
          />
        </label>

        <label className="ec-field">
          <span>{t("Excluded words (comma-separated)")}</span>
          <input
            type="text"
            className="ec-input"
            value={excludeText}
            onChange={(ev) => setExcludeText(ev.target.value)}
            placeholder={t("For example, sandbox game, Minecraft, giveaway")}
          />
        </label>

        {isCreator ? (
          <div className="ec-form-row">
            <label className="ec-field">
              <span>{t("Creator’s accounts on each platform (one per line, platform:handle)")}</span>
              <textarea
                className="ec-textarea"
                rows={3}
                value={accountsText}
                onChange={(ev) => setAccountsText(ev.target.value)}
                placeholder={t("x:zuchiangmai\nxhs:4SeasChiangMai\nwx:ZuzaluChiangMai")}
              />
            </label>
            <label className="ec-field">
              <span>{t("Websites or domains (identifies original posts and backlinks)")}</span>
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
              <span>{t("Host and speaker handles (grouped as Official)")}</span>
              <input
                type="text"
                className="ec-input"
                value={accountsText}
                onChange={(ev) => setAccountsText(ev.target.value)}
                placeholder="@handle1, @handle2"
              />
            </label>

            <label className="ec-field">
              <span>{t("Sign-up and announcement links (Luma, WeChat, posts)")}</span>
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
                <span>{t("Search terms from several angles (one per line; words separated by spaces are matched)")}</span>
                <button type="button" className="ec-link-btn" disabled={suggesting} onClick={onSuggest}>
                  {suggesting ? t("Generating…", { $ctx: "busy button label" }) : t("Suggest Search Terms with AI")}
                </button>
              </div>
              <textarea
                className="ec-textarea"
                rows={3}
                value={queriesText}
                onChange={(ev) => setQueriesText(ev.target.value)}
                placeholder={t("If left blank, the event title and key tags are used.")}
              />
            </div>

            <div className="ec-field">
              <div className="ec-field-head">
                <span>{t("Channels (set up keys in Settings to use limited channels)")}</span>
                <a className="ec-link-subtle" href="/echo/settings">
                  {t("Manage Keys ›")}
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
                            title={!ch.on ? t("Set up this provider’s key in Settings to use it.") : ""}
                          >
                            {label}
                            {ch.free ? ` · ${t("No key")}` : ""}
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
                {t("Limit for this search ({u} of {m} used this month)", {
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
      .then(() => toast(t("Last review action undone")))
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
      title={t("Review Possible Mentions")}
      description={t("Check whether each quote refers to this watch. Press J or K to move, Y to confirm, N to exclude and Z to undo.")}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          {undoStack.length > 0 ? (
            <button type="button" className="ec-btn" onClick={undoLast}>
              {t("Undo (Z)")}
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
              {t("Confirm All ({n})", { n: list.length })}
            </button>
          ) : null}
          <button type="button" className="ec-btn primary" onClick={() => go(closeHref)}>
            {t("Done")}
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
          {t("To Confirm ({n})", { n: watch.pending.length })}
        </button>
        <button
          type="button"
          className={`ec-chip${tab === "confirmed" ? " on" : ""}`}
          onClick={() => {
            setTab("confirmed");
            setCursor(0);
          }}
        >
          {t("Confirmed ({n})", { n: watch.confirmed.length })}
        </button>
        <button
          type="button"
          className={`ec-chip${tab === "excluded" ? " on" : ""}`}
          onClick={() => {
            setTab("excluded");
            setCursor(0);
          }}
        >
          {t("Excluded ({n})", { n: watch.excludedCount })}
        </button>
      </div>

      {list.length === 0 ? (
        <p className="ec-empty">{t("Nothing left to review.")}</p>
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
                  <span className="ec-muted">{isCreator ? (m.at ? ymdLabel(m.at) : t("Ongoing")) : dayBadgeText(m.day, t)}</span>
                  {m.via === "hand" ? <span className="ec-prec">{t("Link from a resident")}</span> : null}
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
                    {t("Open Original ↗")}
                  </a>
                  <span className="grow" />
                  <select
                    className="ec-select"
                    value={m.role}
                    aria-label={t("Author role")}
                    onChange={(ev) => applyVerdict([m.key], m.verdict, parseRoleValue(ev.target.value))}
                  >
                    <option value="person">{t("Unique participants")}</option>
                    <option value="org">{t("Media and organizations")}</option>
                    <option value="own">{isCreator ? t("Creator’s posts") : t("Official")}</option>
                  </select>
                  <button
                    type="button"
                    className={`ec-btn small${m.verdict === "y" ? " primary" : ""}`}
                    onClick={() => applyVerdict([m.key], "y")}
                  >
                    {t("Confirm (Y)")}
                  </button>
                  <button type="button" className="ec-btn small" onClick={() => applyVerdict([m.key], "n")}>
                    {t("Not Relevant (N)")}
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
