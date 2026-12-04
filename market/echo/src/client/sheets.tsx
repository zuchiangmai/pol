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
      setErr(t("No valid http(s) link found"));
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
        toast(startDiscovery && canStartDiscoveryNow ? t("Watch created and first scan started") : t("Created watch."));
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
      title={t("New Echo Watch")}
      description={t(
        "Only events and creators you set up or scan appear in Echo. Everyday untracked calendar events stay out of the list.",
      )}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn" onClick={closeSheet}>
            {t("Cancel")}
          </button>
          {!eventBlockedForResident ? (
            canStartDiscoveryNow ? (
              <>
                <button type="button" className="ec-btn" disabled={busy || title.trim() === ""} onClick={() => onCreate(false)}>
                  {t("Create Without Scanning")}
                </button>
                <button type="button" className="ec-btn primary" disabled={busy || title.trim() === ""} onClick={() => onCreate(true)}>
                  {busy ? t("Starting…") : t("Create & Start Scan")}
                </button>
              </>
            ) : (
              <button type="button" className="ec-btn primary" disabled={busy || title.trim() === ""} onClick={() => onCreate(false)}>
                {busy ? t("Creating…") : t("Create Watch")}
              </button>
            )
          ) : null}
        </div>
      }
    >
      <div className="ec-form">
        <div className="ec-kind-cards" role="tablist" aria-label={t("Kind")}>
          <button
            type="button"
            role="tab"
            aria-selected={kind === "event"}
            className={`ec-kind-card${kind === "event" ? " on" : ""}`}
            onClick={() => setKind("event")}
          >
            <div className="ec-step-top">
              <span className="ec-kind-tag event">{t("Event")}</span>
              <span className="ec-muted">{t("Stages & viewpoints")}</span>
            </div>
            <strong className="ec-step-title">{t("An event, public talk or outside topic")}</strong>
            <span className="ec-muted">{t("Map how a discussion starts, spreads and diverges. Any resident can paste links.")}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={kind === "creator"}
            className={`ec-kind-card${kind === "creator" ? " on" : ""}`}
            onClick={() => setKind("creator")}
          >
            <div className="ec-step-top">
              <span className="ec-kind-tag creator">{t("Creator")}</span>
              <span className="ec-muted">{t("Posts & outside echoes")}</span>
            </div>
            <strong className="ec-step-title">{t("Official account, scholar or independent creator")}</strong>
            <span className="ec-muted">
              {t("Separate original posts from outside echoes. Only coordinators and the linked creator can edit or paste links.")}
            </span>
          </button>
        </div>

        {eventBlockedForResident ? (
          <div className="ec-rule-callout">
            <strong>{t("Residents can’t start public event watches directly")}</strong>
            <p className="ec-muted-line">
              {t(
                "Only a city coordinator or an event’s host can start an event watch. Switch to Creator to track your own work, or paste links into an existing event watch.",
              )}
            </p>
            <div className="ec-btn-row">
              <button type="button" className="ec-btn small primary" onClick={() => setKind("creator")}>
                {t("Switch to Creator Watch")}
              </button>
            </div>
          </div>
        ) : kind === "event" ? (
          <>
            {importableEvents.length > 0 || steward ? (
              <div className="ec-field">
                <span>{t("How to start")}</span>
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
                      {t("Import City Event ({n})", { n: importableEvents.length })}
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
                        {t("Paste Seed Link")}
                      </button>
                      <button
                        type="button"
                        className={`ec-seg-btn${entryMode === "custom" ? " on" : ""}`}
                        onClick={() => {
                          setEntryMode("custom");
                          setSelectedEventRef("");
                        }}
                      >
                        {t("Custom Topic")}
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
                        <strong>{ev.title || t("Untitled")}</strong>
                        <span className="ec-muted">
                          {mdLabel(wall(ev.start, ev.tz))}
                          {ev.place ? ` · ${ev.place}` : ""}
                          {ev.came > 0 ? ` · ${t("{n} checked in", { n: ev.came })}` : ""}
                        </span>
                      </div>
                      <span className={`ec-tag${selected ? " primary" : ""}`}>
                        {isPrivate ? t("Private event") : selected ? t("Selected") : t("Import")}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {entryMode === "link" ? (
              <div className="ec-rule-box">
                <span className="ec-field-title">{t("Paste a seed article, post or share text")}</span>
                <div className="ec-handle-adder">
                  <input
                    type="text"
                    className="ec-input"
                    value={seedSnippet}
                    onChange={(ev) => setSeedSnippet(ev.target.value)}
                    placeholder={t("Paste share text with a link or an https:// URL…")}
                  />
                  <button type="button" className="ec-btn small" onClick={onExtractSeedSnippet}>
                    {t("Extract Title & Link")}
                  </button>
                </div>
                {parsedSeed ? (
                  <span className="ec-muted">
                    {t("Detected a {pf} seed link. It will be added to collected posts when created.", {
                      pf: platformName(parsedSeed.pf, t),
                    })}
                  </span>
                ) : null}
              </div>
            ) : null}

            <label className="ec-field">
              <span>{t("Event name")}</span>
              <input
                type="text"
                className="ec-input"
                value={title}
                onChange={(ev) => setTitle(ev.target.value)}
                placeholder={t("For example, Sandbox × Xiang Biao: Rebuilding the Nearby")}
              />
            </label>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("Start date")}</span>
                <input type="date" className="ec-input" value={dateStr} onChange={(ev) => setDateStr(ev.target.value)} />
              </label>
              <label className="ec-field">
                <span>{t("Search window")}</span>
                <select
                  className="ec-select ec-full-select"
                  value={windowMode}
                  onChange={(ev) => setWindowMode(ev.target.value === "ongoing" ? "ongoing" : "standard")}
                >
                  <option value="standard">{t("Standard: 7 days before to 30 days after start")}</option>
                  <option value="ongoing">{t("Ongoing: keep tracking from start date")}</option>
                </select>
              </label>
            </div>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("Place or context (optional)")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={place}
                  onChange={(ev) => setPlace(ev.target.value)}
                  placeholder={t("For example, 4Seas Nimman Hall")}
                />
              </label>
              <label className="ec-field">
                <span>{t("Category (optional)")}</span>
                <input
                  type="text"
                  className="ec-input"
                  maxLength={CAT_MAX}
                  value={cat}
                  onChange={(ev) => setCat(ev.target.value)}
                  placeholder={t("For example, Public Talk, Policy Debate, Hackathon")}
                />
              </label>
            </div>

            <label className="ec-field">
              <span>{t("Background (optional)")}</span>
              <textarea
                className="ec-textarea"
                rows={2}
                value={about}
                onChange={(ev) => setAbout(ev.target.value)}
                placeholder={t("Briefly describe what happened and what to watch for")}
              />
            </label>
          </>
        ) : (
          <>
            <div className="ec-rule-box">
              <div className="ec-field-head">
                <span className="ec-field-title">{t("Identity & access")}</span>
                <span className="ec-muted">{t("Only coordinators and the linked creator can paste links")}</span>
              </div>
              {steward ? (
                <>
                  <div className="ec-seg">
                    <button
                      type="button"
                      className={`ec-seg-btn${creatorBindMode === "resident" ? " on" : ""}`}
                      onClick={() => setCreatorBindMode("resident")}
                    >
                      {t("Link City Resident")}
                    </button>
                    <button
                      type="button"
                      className={`ec-seg-btn${creatorBindMode === "public" ? " on" : ""}`}
                      onClick={() => setCreatorBindMode("public")}
                    >
                      {t("Official or Outside Creator")}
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
                        aria-label={t("Creator’s city identity")}
                      />
                    </>
                  ) : (
                    <span className="ec-muted">
                      {t("Without a linked resident identity, only city coordinators can manage accounts and paste links.")}
                    </span>
                  )}
                </>
              ) : (
                <span className="ec-muted">
                  {t("Linked to your city identity. Only city coordinators and you can manage accounts and paste links.")}
                </span>
              )}
            </div>

            <div className="ec-form-row">
              <label className="ec-field">
                <span>{t("Creator name")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={title}
                  onChange={(ev) => setTitle(ev.target.value)}
                  placeholder={t("For example, ZuChiangMai or a creator’s name")}
                />
              </label>
              <label className="ec-field">
                <span>{t("Role or focus (optional)")}</span>
                <input
                  type="text"
                  className="ec-input"
                  value={roleLabel}
                  onChange={(ev) => setRoleLabel(ev.target.value)}
                  placeholder={t("For example, Official community account, Anthropologist, Independent creator")}
                />
              </label>
            </div>

            <div className="ec-rule-box">
              <div>
                <span className="ec-field-title">{t("Creator’s accounts and domains (original-post anchors)")}</span>
                <p className="ec-muted-line">
                  {t("Posts from these accounts or domains count as the creator’s own posts. Mentions by others count as outside echoes.")}
                </p>
              </div>
              {handles.length > 0 || domains.length > 0 ? (
                <div className="ec-ch-pills">
                  {handles.map((h, idx) => (
                    <span key={`${h.pf}:${h.handle}`} className="ec-term-pill">
                      <strong>{platformName(h.pf, t)}</strong> @{h.handle}
                      <button type="button" aria-label={t("Remove")} onClick={() => setHandles((prev) => prev.filter((_, i) => i !== idx))}>
                        ×
                      </button>
                    </span>
                  ))}
                  {domains.map((d, idx) => (
                    <span key={d} className="ec-term-pill">
                      {d}
                      <button type="button" aria-label={t("Remove")} onClick={() => setDomains((prev) => prev.filter((_, i) => i !== idx))}>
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
                  aria-label={t("Platform")}
                  onChange={(ev) => setNewHandlePf(ev.target.value)}
                >
                  {CREATOR_PLATFORMS.map((pf) => (
                    <option key={pf} value={pf}>
                      {platformName(pf, t)}
                    </option>
                  ))}
                  <option value="domain">{t("Website or Domain")}</option>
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
                  placeholder={t("Enter @handle, domain or paste a profile URL…")}
                />
                <button type="button" className="ec-btn small" onClick={onAddCreatorEntry}>
                  {t("+ Add Account")}
                </button>
              </div>
            </div>

            <label className="ec-field">
              <span>{t("Bio (optional)")}</span>
              <textarea
                className="ec-textarea"
                rows={2}
                value={about}
                onChange={(ev) => setAbout(ev.target.value)}
                placeholder={t("Briefly describe this creator’s work and connection to the city")}
              />
            </label>
          </>
        )}

        {!eventBlockedForResident ? (
          <div className="ec-rule-box">
            <div className="ec-field-head">
              <span className="ec-field-title">{t("Search terms & noise filters")}</span>
              {steward ? (
                <button type="button" className="ec-link-btn" onClick={onGenerateQueries}>
                  {t("Suggest Search Queries")}
                </button>
              ) : null}
            </div>

            <div className="ec-field">
              <span className="ec-muted">{t("Core search terms (defaults to the name; space-separated words must all match)")}</span>
              {terms.length > 0 ? (
                <div className="ec-ch-pills">
                  {terms.map((item, idx) => (
                    <span key={item} className="ec-term-pill">
                      {item}
                      <button type="button" aria-label={t("Remove")} onClick={() => setTerms((prev) => prev.filter((_, i) => i !== idx))}>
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
                  placeholder={t("Type a keyword or tag and press Return…")}
                />
                <button
                  type="button"
                  className="ec-btn small"
                  onClick={() => addChipToList(termDraft, terms, setTerms, () => setTermDraft(""))}
                >
                  {t("Add")}
                </button>
              </div>
            </div>

            <div className="ec-field">
              <span className="ec-muted">
                {t("Excluded words (posts matching any word in title or body are dropped before AI review)")}
              </span>
              {exclude.length > 0 ? (
                <div className="ec-ch-pills">
                  {exclude.map((item, idx) => (
                    <span key={item} className="ec-term-pill warn">
                      -{item}
                      <button type="button" aria-label={t("Remove")} onClick={() => setExclude((prev) => prev.filter((_, i) => i !== idx))}>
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
                  placeholder={t("For example, Minecraft, job ads, giveaway")}
                />
                <button
                  type="button"
                  className="ec-btn small"
                  onClick={() => addChipToList(excludeDraft, exclude, setExclude, () => setExcludeDraft(""))}
                >
                  {t("Add Exclusion")}
                </button>
              </div>
            </div>

            {steward && queries.length > 0 ? (
              <div className="ec-field">
                <span className="ec-muted">{t("Queries to run:")}</span>
                <div className="ec-ch-pills">
                  {queries.map((q, idx) => (
                    <span key={q} className="ec-term-pill">
                      {q}
                      <button type="button" aria-label={t("Remove")} onClick={() => setQueries((prev) => prev.filter((_, i) => i !== idx))}>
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
                    {t("Channels & call budget (est. ≤ {est} paid calls · cap {max} per run)", {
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
                    aria-label={t("Hard call cap per run")}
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
                              {ch.free ? ` · ${t("No key")}` : ""}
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
      title={t("Echo Watch & Attribution Rules")}
      description={t("How items enter Echo, who can create or edit watches, how noise is filtered, and how posts are attributed.")}
      closeLabel={t("Close")}
      className="ec-sheet-wide"
      actions={
        <div className="ec-sheet-foot">
          <button type="button" className="ec-btn primary" onClick={closeSheet}>
            {t("Got It")}
          </button>
        </div>
      }
    >
      <div className="ec-rules-grid">
        <section className="ec-rule-sec">
          <h4>{t("1. Admission: Untracked Events Stay Out")}</h4>
          <p className="ec-muted-line">
            {t(
              "Everyday calendar events don’t appear in Watches until Echo research is started, keeping 0-post recurring meetups out of the rail. Import them anytime from New Watch. Link-only private events are never searched outside the city.",
            )}
          </p>
        </section>
        <section className="ec-rule-sec">
          <h4>{t("2. Permissions: Open Events, Protected Creators")}</h4>
          <p className="ec-muted-line">
            {t(
              "Event watches are started by coordinators or event hosts, and any resident can contribute links (stewards confirm immediately; resident submissions enter To Confirm). Creator watches can only be created, edited or added to by coordinators and the linked creator.",
            )}
          </p>
        </section>
        <section className="ec-rule-sec">
          <h4>{t("3. Filtering: Three-Stage Funnel & Paid-Call Cutoff")}</h4>
          <p className="ec-muted-line">
            {t(
              "1) Posts matching excluded words are dropped upfront without spending review quota. 2) Paid channels stop paging when first-page precision falls below 10%. 3) Direct backlinks or multi-anchor hits confirm automatically, while ambiguous matches go to To Confirm.",
            )}
          </p>
        </section>
        <section className="ec-rule-sec">
          <h4>{t("4. Attribution: Separating Official & Original Posts")}</h4>
          <p className="ec-muted-line">
            {t(
              "In event watches, posts from host or speaker accounts are labeled Official so outside mention counts stay independent. In creator watches, posts from linked accounts or domains count as original posts, and outside replies or discussions within 14 days link back to that work.",
            )}
          </p>
        </section>
      </div>
    </Sheet>
  );
}
