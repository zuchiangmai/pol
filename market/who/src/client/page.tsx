import { type ActionOutcome, type Source, seatDid, shortInviteLink, shortName } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { PersonAvatar, Sigil } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useState } from "react";
import type { AssignSeatOutput, IssueSeatOutput, RevokeGardenOutput, SeatLinkOutput, WithdrawSeatOutput } from "../commands.ts";
import type { WhoBoard, WhoGuest, WhoOld, WhoResident, WhoRole, WhoSeat, WhoSpace } from "../model.ts";
import "./who.css";
import type { WhoFilter, WhoStoreProps } from "./store.ts";

export interface WhoFace {
  readonly hooks: {
    readonly board: Source<WhoBoard>;
    readonly names: Source<ReadonlyMap<string, string>>;
    readonly spaces: Source<ReadonlyMap<string, WhoSpace>>;
  };
  readonly issue: (name: string, until: number) => Promise<ActionOutcome<IssueSeatOutput>>;
  readonly link: (seat: string) => Promise<ActionOutcome<SeatLinkOutput>>;
  readonly assign: (seat: string, person: string) => Promise<ActionOutcome<AssignSeatOutput>>;
  readonly withdraw: (seat: string) => Promise<ActionOutcome<WithdrawSeatOutput>>;
  readonly revokeGarden: (person: string, reason?: string) => Promise<ActionOutcome<RevokeGardenOutput>>;
  readonly origin: () => string;
  readonly copy: (text: string) => Promise<boolean>;
}

type WhoProps = EntryProps<"main", WhoFace, "who.page" | "who.hosted", "who"> & WhoStoreProps;
type T = WhoProps["t"];

const FOREVER = 8.64e15;
const DAY = 86_400_000;
const SPLIT = 768;

interface Row {
  readonly id: string;
  readonly slug: string;
  readonly did: string;
  readonly name: string;
  readonly handle: string;
  readonly resident?: WhoResident;
  readonly guest?: WhoGuest;
  readonly seat?: WhoSeat;
  readonly old?: WhoOld;
}

type Open =
  | { readonly kind: "issue" }
  | { readonly kind: "link"; readonly title: string; readonly url: string }
  | { readonly kind: "assign"; readonly seat: WhoSeat }
  | { readonly kind: "withdraw"; readonly seat: WhoSeat }
  | { readonly kind: "revokeGarden"; readonly did: string; readonly name: string; readonly handle: string };

const seatId = (cid: string): string => `visa:${cid}`;
const rowHref = (slug: string): string => (slug.startsWith("@") ? `/who/${slug}` : `/who/${encodeURIComponent(slug)}`);
const matchesSelected = (row: Row, selected: string): boolean =>
  selected !== "" && (row.slug === selected || row.id === selected || row.did === selected);

function nameFromMap(names: ReadonlyMap<string, string>, did: string): string {
  return names.get(did) ?? shortName(did);
}

function rowsOf(board: WhoBoard, names: ReadonlyMap<string, string>): Row[] {
  const usedSlugs = new Set<string>();
  const takeSlug = (preferred: string, fallback: string): string => {
    if (preferred !== "" && !usedSlugs.has(preferred)) {
      usedSlugs.add(preferred);
      return preferred;
    }
    usedSlugs.add(fallback);
    return fallback;
  };
  const byName = (a: Omit<Row, "slug">, b: Omit<Row, "slug">): number => a.name.localeCompare(b.name) || a.did.localeCompare(b.did);
  const open = board.seats.filter((s) => s.state === "open");
  const done = board.seats.filter((s) => s.state !== "open");
  const seatBase = (s: WhoSeat): Omit<Row, "slug"> => ({
    id: seatId(s.cid),
    did: seatDid(s.cid),
    name: `@${s.name}`,
    handle: s.name,
    seat: s,
  });
  const guests = board.guests.map(
    (g): Omit<Row, "slug"> => ({
      id: g.did,
      did: g.did,
      name: nameFromMap(names, g.did),
      handle: g.handle,
      guest: g,
    }),
  );
  const ordered: Omit<Row, "slug">[] = [
    ...open.map(seatBase),
    ...board.residents
      .map((r): Omit<Row, "slug"> => ({ id: r.did, did: r.did, name: nameFromMap(names, r.did), handle: r.handle, resident: r }))
      .sort(byName),
    ...guests,
    ...done.map(seatBase),
    ...board.old.map((o): Omit<Row, "slug"> => ({ id: o.did, did: o.did, name: nameFromMap(names, o.did), handle: o.handle, old: o })),
  ];
  return ordered.map((r) => ({ ...r, slug: takeSlug(r.handle ? `@${r.handle}` : "", r.id) }));
}

const inFilter = (row: Row, filter: WhoFilter): boolean =>
  filter === "all"
    ? !(row.seat && row.seat.state === "claimed")
    : filter === "residents"
      ? !!row.resident
      : filter === "guests"
        ? !!row.guest
        : filter === "seats"
          ? !!row.seat
          : !!row.old;

const matches = (row: Pick<Row, "id" | "did" | "name" | "handle">, query: string): boolean => {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  return q === "" || row.name.toLowerCase().includes(q) || row.handle.includes(q) || row.did.toLowerCase().includes(q);
};

const roleWord = (t: T, role: WhoRole): string =>
  role === "coordinator" ? t("Coordinator") : role === "curator" ? t("Curator") : t("Inviter");

const serviceWord = (t: T, svc: string): string => {
  switch (svc) {
    case "garden":
      return t("Garden");
    case "storage":
      return t("Storage", { $ctx: "Quota: what a person keeps on the city's server, in bytes" });
    case "ai":
      return t("AI Chat & Translation", { $ctx: "Quota: the city's AI service, counted in tokens" });
    case "stt":
      return t("Transcription", { $ctx: "Quota: speech-to-text, counted in minutes of audio" });
    case "art":
      return t("Image Generation", { $ctx: "Quota: pictures made by the image service" });
    case "shot":
      return t("Web Screenshots", { $ctx: "Quota: screenshots of web pages taken by the server" });
    case "zutalk":
      return "ZuTalk";
    default:
      return t("City Services");
  }
};

const seatWord = (t: T, s: WhoSeat): string =>
  s.state === "open"
    ? t("Waiting to be claimed", { $ctx: "Reserved visa status" })
    : s.state === "expired"
      ? t("Expired", { $ctx: "Reserved visa status: it ran out unclaimed" })
      : s.claim?.assigned
        ? t("Assigned", { $ctx: "Reserved visa status: a coordinator gave it to someone already registered" })
        : t("Claimed", { $ctx: "Reserved visa status" });

interface TagBadge {
  readonly label: string;
  readonly tone?: "guest";
}

function tagsOf(t: T, row: Row): TagBadge[] {
  if (row.seat) return [{ label: seatWord(t, row.seat) }, ...(row.seat.roles ?? []).map((r) => ({ label: roleWord(t, r) }))];
  if (row.old)
    return [{ label: t("Unclaimed (V0.2)", { $ctx: "Someone from the old city software who has not taken their identity over yet" }) }];
  if (row.guest) {
    const out: TagBadge[] = [{ label: t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" }), tone: "guest" }];
    if (row.guest.garden) out.push({ label: t("Has Garden") });
    if (row.guest.full.length > 0) out.push({ label: t("At Limit", { $ctx: "Quota filter: people who used up a quota" }) });
    return out;
  }
  return (row.resident?.roles ?? []).map((r) => ({ label: roleWord(t, r) }));
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function WhoPage(props: WhoProps): ReactNode {
  const { useBoard, useMe, useCity, renderFactorySlot, go, sub, t } = props;
  const identityLoading = useMe((m) => m.loading === true);
  const boardLoaded = useBoard((b) => b.loaded);
  const boardCityReady = useBoard((b) => b.cityReady);
  const cityLoaded = useCity((c) => c.loaded);
  const loaded = boardLoaded && !identityLoading;
  const cityReady = boardCityReady && cityLoaded;
  const can = useBoard((b) => b.can);
  const [sheet, setSheet] = useState<Open | null>(null);
  const selected = decodeURIComponent(sub ?? "");
  const title = "Who";
  const back = { label: t("Home"), go: () => go("/") };
  const plain = <PageBar title={title} picture={null} back={back} />;
  const bar = renderFactorySlot(
    "city.bar",
    { title, picture: { app: { icon: "p-kline", color: "ink" } }, ...(selected ? { goBack: "/who", splitAt: SPLIT } : {}) },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  const denied = loaded && cityReady && !can;
  const showLink = async (title: string, cid: string, reservedHandle?: string): Promise<void> => {
    const res = await props.link(cid);
    if (!res.ok) {
      props.toast(res.error.messageKey, true);
      return;
    }
    const handle = reservedHandle ?? (title.startsWith("@") ? title.slice(1).trim().toLowerCase() : "");
    setSheet({ kind: "link", title, url: shortInviteLink(props.origin(), res.data.code, handle ? { reservedHandle: handle } : undefined) });
  };
  const tools: Tools = { ...props, open: setSheet, showLink };
  return (
    <div className="frame who-frame">
      {bar}
      {line}
      {denied ? (
        <div className="who-denied">
          <EmptyState title={t("Only coordinators can open who.")} />
        </div>
      ) : (
        <div className={`who${selected ? " who-picked" : ""}`}>
          <List tools={tools} selected={selected} />
          <section className="who-detail" aria-label={t("Details")}>
            {loaded ? <Detail tools={tools} selected={selected} /> : <SectionSkeleton variant="reader" label={title} />}
          </section>
        </div>
      )}
      <Sheets tools={tools} sheet={sheet} close={() => setSheet(null)} />
    </div>
  );
}

interface Tools extends WhoProps {
  readonly open: (sheet: Open) => void;
  readonly showLink: (title: string, cid: string, reservedHandle?: string) => Promise<void>;
}

const FILTERS: readonly WhoFilter[] = ["all", "residents", "guests", "seats", "old"];

function filterWord(t: T, f: WhoFilter): string {
  if (f === "all") return t("All", { $ctx: "Filter: every person in the city" });
  if (f === "residents") return t("Residents");
  if (f === "guests") return t("Visitors", { $ctx: "Filter: non-resident visitors associated with city services or gardens" });
  if (f === "seats") return t("Reserved Visas");
  return t("Unclaimed (V0.2)", { $ctx: "Someone from the old city software who has not taken their identity over yet" });
}

function WhoRowItem({
  row,
  selected,
  used,
  useName,
  useAvatar,
  useFile,
  go,
  t,
}: {
  readonly row: Row;
  readonly selected: boolean;
  readonly used: number | undefined;
  readonly useName: WhoProps["useName"];
  readonly useAvatar: WhoProps["useAvatar"];
  readonly useFile: WhoProps["useFile"];
  readonly go: WhoProps["go"];
  readonly t: T;
}): ReactNode {
  const liveName = useName(row.did);
  const label = row.seat ? row.name : liveName;
  return (
    <li>
      <button
        type="button"
        className={selected ? "on" : ""}
        aria-current={selected ? "true" : undefined}
        onClick={() => go(rowHref(row.slug))}
      >
        <Face row={row} useAvatar={useAvatar} useFile={useFile} size={36} />
        <span className="who-who">
          <b>{label}</b>
          <span className="who-sub">
            {row.handle && !row.seat ? <span>@{row.handle}</span> : null}
            {tagsOf(t, row).map((tag) => (
              <span key={tag.label} className={tag.tone === "guest" ? "who-tag who-tag-guest" : "who-tag"}>
                {tag.label}
              </span>
            ))}
            {row.seat ? <Unsent pending={row.seat.pending} /> : null}
          </span>
        </span>
        {used !== undefined ? <span className="who-fig">{fmt.bytes(used)}</span> : null}
      </button>
    </li>
  );
}

function List({ tools, selected }: { readonly tools: Tools; readonly selected: string }): ReactNode {
  const { useBoard, useNames, useSpaces, useStore, actions, useName, useAvatar, useFile, go, open, t } = tools;
  const board = useBoard((b) => b);
  const names = useNames((n) => n);
  const spaces = useSpaces((s) => s);
  const filter = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const rows = rowsOf(board, names).filter((r) => inFilter(r, filter) && matches(r, query));
  const writable = board.can && board.closed === 0;
  return (
    <section className="who-list" aria-label={t("People")}>
      <header className="who-head">
        <h2>Who</h2>
        {writable ? (
          <Button variant="primary" className="who-issue" onClick={() => open({ kind: "issue" })}>
            {t("Issue Reserved Visa")}
          </Button>
        ) : null}
      </header>
      <input
        className="ui-field-box who-search"
        type="search"
        aria-label={t("Search by name, @handle or DID")}
        placeholder={t("Search by name, @handle or DID")}
        value={query}
        onChange={(e) => actions.setQuery(e.target.value)}
      />
      <div className="who-chips" role="tablist" aria-label={t("Show")}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            className={filter === f ? "on" : ""}
            onClick={() => actions.setFilter(f)}
          >
            {filterWord(t, f)}
          </button>
        ))}
      </div>
      {!board.loaded ? (
        <SectionSkeleton variant="rows" rows={6} label={t("People")} />
      ) : rows.length === 0 ? (
        <p className="who-empty">{t("No one here")}</p>
      ) : (
        <ul className="who-rows">
          {rows.map((row) => (
            <WhoRowItem
              key={row.id}
              row={row}
              selected={matchesSelected(row, selected)}
              used={spaces.get(row.did)?.used}
              useName={useName}
              useAvatar={useAvatar}
              useFile={useFile}
              go={go}
              t={t}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Face({
  row,
  useAvatar,
  useFile,
  size,
}: {
  readonly row: Pick<Row, "did" | "seat">;
  readonly useAvatar: WhoProps["useAvatar"];
  readonly useFile: WhoProps["useFile"];
  readonly size: number;
}): ReactNode {
  const avatar = useAvatar(row.did);
  if (row.seat) return <Sigil value={row.did} size={size} className="who-face" />;
  return <PersonAvatar did={row.did} avatar={avatar} useFile={useFile} size={size} className="who-face" />;
}

function PersonLabel({ did, useName }: { readonly did: string; readonly useName: WhoProps["useName"] }): ReactNode {
  return <>{useName(did)}</>;
}

function Detail({ tools, selected }: { readonly tools: Tools; readonly selected: string }): ReactNode {
  const { useBoard, useNames, t } = tools;
  const board = useBoard((b) => b);
  const names = useNames((n) => n);
  const row = rowsOf(board, names).find((r) => matchesSelected(r, selected));
  if (!row) return <p className="who-none">{selected ? t("No one here") : t("Choose someone on the left.")}</p>;
  return <Person tools={tools} row={row} board={board} />;
}

function Person({ tools, row, board }: { readonly tools: Tools; readonly row: Row; readonly board: WhoBoard }): ReactNode {
  const { useNames, useSpaces, useName, useAvatar, useFile, renderSlot, copy, toast, go, t } = tools;
  const names = useNames((n) => n);
  const space = useSpaces((s) => s.get(row.did));
  const liveName = useName(row.did) ?? row.name;
  const claimName = useName(row.seat?.claim?.by ?? row.did) ?? shortName(row.seat?.claim?.by ?? row.did);
  const displayName = row.seat ? row.name : liveName;
  const seat = row.seat;
  const writable = board.can && board.closed === 0;
  const garden = seat?.claim ? seat.claim.by : row.did;
  const handle = row.handle;
  const fill = seat && seat.state === "open" && writable ? { seat: seat.cid } : {};
  const copyDid = async (): Promise<void> => {
    if (await copy(row.did)) toast(t("Copied"));
    else toast(t("Couldn’t copy."), true);
  };
  return (
    <article className="who-person">
      <header className="who-card">
        <Face row={row} useAvatar={useAvatar} useFile={useFile} size={64} />
        <div className="who-card-id">
          <h2>{displayName}</h2>
          {handle && !seat ? <p className="who-handle">@{handle}</p> : null}
          <button type="button" className="who-did" title={row.did} onClick={copyDid}>
            <code>{row.did}</code>
          </button>
          <p className="who-sub">
            {tagsOf(t, row).map((tag) => (
              <span key={tag.label} className={tag.tone === "guest" ? "who-tag who-tag-guest" : "who-tag"}>
                {tag.label}
              </span>
            ))}
          </p>
        </div>
      </header>

      <section className="who-block">
        <h3>{row.guest ? t("Role & Connected Services") : t("Role")}</h3>
        <dl className="who-facts">
          {row.resident ? (
            <>
              <dt>{t("Role")}</dt>
              <dd>{row.resident.roles.length ? fmt.list(row.resident.roles.map((r) => roleWord(t, r))) : t("Resident")}</dd>
              <dt>{t("Resident since")}</dt>
              <dd>{row.resident.since === undefined ? "—" : fmt.date(row.resident.since)}</dd>
            </>
          ) : null}
          {row.guest ? (
            <>
              <dt>{t("Role")}</dt>
              <dd>{t("Visitor (not a resident)")}</dd>
              <dt>{t("Connected services")}</dt>
              <dd>{row.guest.services.length ? fmt.list(row.guest.services.map((s) => serviceWord(t, s))) : "—"}</dd>
            </>
          ) : null}
          {seat ? (
            <>
              {seat.roles && seat.roles.length > 0 ? (
                <>
                  <dt>{t("Role")}</dt>
                  <dd>{fmt.list(seat.roles.map((r) => roleWord(t, r)))}</dd>
                </>
              ) : null}
              <dt>{t("Issued by")}</dt>
              <dd>
                <PersonLabel did={seat.by} useName={useName} />
              </dd>
              <dt>{t("Issued on")}</dt>
              <dd>{fmt.date(seat.at)}</dd>
              <dt>{t("Valid until")}</dt>
              <dd>
                {seat.until >= FOREVER
                  ? t("No expiry", { $ctx: "How long a pending visa lasts: valid until someone claims it or it is withdrawn" })
                  : fmt.date(seat.until)}
              </dd>
            </>
          ) : null}
          {row.old ? (
            <>
              <dt>{t("Role")}</dt>
              <dd>{t("Unclaimed (V0.2)", { $ctx: "Someone from the old city software who has not taken their identity over yet" })}</dd>
            </>
          ) : null}
        </dl>
        {seat?.claim ? (
          <p className="who-went">
            {seat.claim.assigned ? t("Assigned to {name}", { name: claimName }) : t("Claimed by {name}", { name: claimName })}{" "}
            <button
              type="button"
              className="who-plain"
              onClick={() => {
                const claimedBy = seat.claim?.by ?? "";
                const claimedRow = rowsOf(board, names).find((r) => !r.seat && r.did === claimedBy);
                go(claimedRow ? rowHref(claimedRow.slug) : `/who/${encodeURIComponent(claimedBy)}`);
              }}
            >
              {t("View", { $ctx: "Button: open this person's details" })}
            </button>
          </p>
        ) : null}
        {row.resident ? (
          <div className="who-acts">
            <Button onClick={() => go(`/embassy/people/${encodeURIComponent(row.did)}`)}>{t("View in Embassy")}</Button>
            <Button onClick={() => go(`/embassy/quota/people/${encodeURIComponent(row.did)}`)}>{t("View Quota")}</Button>
          </div>
        ) : null}
        {row.guest ? (
          <div className="who-acts">
            <Button onClick={() => go(`/embassy/people/${encodeURIComponent(row.did)}`)}>{t("View in Embassy")}</Button>
            <Button onClick={() => go(`/embassy/quota/people/${encodeURIComponent(row.did)}`)}>{t("View Quota")}</Button>
            {writable && (row.guest.garden || row.handle) ? (
              <Button
                className="who-danger"
                onClick={() => tools.open({ kind: "revokeGarden", did: row.did, name: displayName, handle: row.handle })}
              >
                {t("Take Down Garden")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {row.old && writable ? (
          <div className="who-acts">
            <Button
              className="who-danger"
              onClick={() => tools.open({ kind: "revokeGarden", did: row.did, name: displayName, handle: row.handle })}
            >
              {t("Take Down Garden")}
            </Button>
          </div>
        ) : null}
        {seat && seat.state === "open" && writable ? (
          <div className="who-acts">
            <Button onClick={() => void tools.showLink(`@${seat.name}`, seat.cid, seat.name)}>
              {t("Link", { $ctx: "Button: view this invitation's link again" })}
            </Button>
            <Button onClick={() => tools.open({ kind: "assign", seat })}>{t("Assign to Someone Registered")}</Button>
            <Button className="who-danger" onClick={() => tools.open({ kind: "withdraw", seat })}>
              {t("Withdraw", { $ctx: "Button: withdraw this reserved visa" })}
            </Button>
          </div>
        ) : null}
      </section>

      <section className="who-block">
        <h3>{t("Personal Page")}</h3>
        {renderSlot("who.page", { did: seat && !seat.claim ? row.did : garden, handle, ...fill })}
      </section>

      <section className="who-block">
        <h3>{t("Hosted Data")}</h3>
        {space && !seat ? (
          <div className="who-bar">
            <div className="who-bar-head">
              <span>{t("Storage")}</span>
              <span className="who-fig">{t("{used} of {quota}", { used: fmt.bytes(space.used), quota: fmt.bytes(space.quota) })}</span>
            </div>
            <div className="who-meter" aria-hidden="true">
              <i style={{ width: `${Math.min(100, space.quota > 0 ? (space.used / space.quota) * 100 : 0)}%` }} />
            </div>
          </div>
        ) : null}
        {renderSlot("who.hosted", { did: seat && !seat.claim ? row.did : garden, handle })}
      </section>
    </article>
  );
}

function Sheets({ tools, sheet, close }: { readonly tools: Tools; readonly sheet: Open | null; readonly close: () => void }): ReactNode {
  if (!sheet) return null;
  if (sheet.kind === "issue") return <IssueSheet tools={tools} close={close} />;
  if (sheet.kind === "link") return <LinkSheet tools={tools} title={sheet.title} url={sheet.url} close={close} />;
  if (sheet.kind === "assign") return <AssignSheet tools={tools} seat={sheet.seat} close={close} />;
  if (sheet.kind === "revokeGarden") return <RevokeGardenSheet tools={tools} target={sheet} close={close} />;
  return <WithdrawSheet tools={tools} seat={sheet.seat} close={close} />;
}

function useRun(close: () => void): {
  readonly busy: boolean;
  readonly err: string;
  readonly setErr: (e: string) => void;
  run(fn: () => Promise<void>): Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return {
    busy,
    err,
    setErr,
    async run(fn) {
      setBusy(true);
      setErr("");
      try {
        await fn();
      } catch (e) {
        setErr(said(e));
        return;
      } finally {
        setBusy(false);
      }
      close();
    },
  };
}

function IssueSheet({ tools, close }: { readonly tools: Tools; readonly close: () => void }): ReactNode {
  const { t, issue, go } = tools;
  const DAYS: readonly (readonly [number, string])[] = [
    [30, t("{n, plural, one {# day} other {# days}}", { n: 30 })],
    [90, t("{n, plural, one {# day} other {# days}}", { n: 90 })],
    [365, t("1 year")],
    [0, t("No expiry", { $ctx: "How long a pending visa lasts: valid until someone claims it or it is withdrawn" })],
  ];
  const [name, setName] = useState("");
  const [days, setDays] = useState(0);
  const { busy, err, setErr, run } = useRun(() => undefined);
  const yes = (): void => {
    if (!name.trim()) {
      setErr(t("Enter a name first."));
      return;
    }
    void run(async () => {
      const clean = name.trim().toLowerCase();
      const res = await issue(clean, days ? Date.now() + days * DAY : FOREVER);
      if (!res.ok) throw new Error(res.error.messageKey);
      go(`/who/@${clean}`);
      await tools.showLink(`@${clean}`, res.data.cid, clean);
    });
  };
  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={t("Issue Reserved Visa")}
      closeLabel={t("Close")}
      error={err}
      actions={
        <>
          <Button onClick={close}>{t("Cancel")}</Button>
          <Button variant="primary" disabled={busy} onClick={yes}>
            {t("Issue", { $ctx: "Button: complete this pending visa" })}
          </Button>
        </>
      }
    >
      <input
        className="ui-field-box who-in"
        placeholder={t("Reserved name")}
        aria-label={t("Reserved name")}
        maxLength={32}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={name}
        onChange={(e) => setName(e.target.value.toLowerCase())}
        onKeyDown={(e) => {
          if (e.key === "Enter") yes();
        }}
      />
      <p className="who-meta">{t("2 to 32 characters: lowercase letters, numbers and hyphens")}</p>
      <p className="who-meta">{t("Valid for")}</p>
      <div className="who-chips">
        {DAYS.map(([d, label]) => (
          <button key={d} type="button" className={d === days ? "on" : ""} aria-pressed={d === days} onClick={() => setDays(d)}>
            {label}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function pathAndHashOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}

function LinkSheet({
  tools,
  title,
  url,
  close,
}: {
  readonly tools: Tools;
  readonly title: string;
  readonly url: string;
  readonly close: () => void;
}): ReactNode {
  const { t, copy, toast, go } = tools;
  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={title}
      closeLabel={t("Close")}
      actions={
        <>
          <Button
            onClick={() => {
              close();
              go(pathAndHashOf(url));
            }}
          >
            {t("Open Invitation")}
          </Button>
          <Button
            variant="primary"
            onClick={async () => {
              if (await copy(url)) toast(t("Copied"));
              else toast(t("Couldn’t copy."), true);
            }}
          >
            {t("Copy Link")}
          </Button>
        </>
      }
    >
      <p className="who-meta">
        {t(
          "Share this invitation link. Opening it shows their personal invitation card, previews their Garden page, and binds it to their Zuzalu Passport.",
        )}
      </p>
      <code className="who-url">{url}</code>
    </Sheet>
  );
}

function AssignMatch({
  did,
  handle,
  useName,
  useAvatar,
  useFile,
}: {
  readonly did: string;
  readonly handle: string;
  readonly useName: WhoProps["useName"];
  readonly useAvatar: WhoProps["useAvatar"];
  readonly useFile: WhoProps["useFile"];
}): ReactNode {
  const name = useName(did);
  const avatar = useAvatar(did);
  return (
    <div className="who-match">
      <PersonAvatar did={did} avatar={avatar} useFile={useFile} size={40} className="who-face" />
      <span className="who-who">
        <b>{name}</b>
        <span className="who-sub">{handle ? `@${handle}` : <code>{did}</code>}</span>
      </span>
    </div>
  );
}

function AssignCandidate({
  did,
  handle,
  guest,
  useName,
  useAvatar,
  useFile,
  onPick,
  t,
}: {
  readonly did: string;
  readonly handle: string;
  readonly guest: boolean;
  readonly useName: WhoProps["useName"];
  readonly useAvatar: WhoProps["useAvatar"];
  readonly useFile: WhoProps["useFile"];
  readonly onPick: (did: string) => void;
  readonly t: T;
}): ReactNode {
  const name = useName(did);
  const avatar = useAvatar(did);
  return (
    <li>
      <button type="button" onClick={() => onPick(did)}>
        <PersonAvatar did={did} avatar={avatar} useFile={useFile} size={32} className="who-face" />
        <span className="who-who">
          <b>{name}</b>
          <span className="who-sub">
            {handle ? <span>@{handle}</span> : null}
            {guest ? (
              <span className="who-tag who-tag-guest">{t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" })}</span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}

function AssignSheet({ tools, seat, close }: { readonly tools: Tools; readonly seat: WhoSeat; readonly close: () => void }): ReactNode {
  const { t, useBoard, useNames, useName, useAvatar, useFile, assign } = tools;
  const residents = useBoard((b) => b.residents);
  const guests = useBoard((b) => b.guests);
  const names = useNames((n) => n);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const { busy, err, run } = useRun(close);
  const q = query.trim();
  const typed = q.startsWith("did:") ? q : "";
  const candidates = [
    ...residents.map((r) => ({ did: r.did, handle: r.handle, guest: false })),
    ...guests.map((g) => ({ did: g.did, handle: g.handle, guest: true })),
  ];
  const found =
    q === ""
      ? []
      : candidates.filter((r) => matches({ id: r.did, did: r.did, name: nameFromMap(names, r.did), handle: r.handle }, q)).slice(0, 6);
  const target = picked || typed;
  const handleOf = (did: string): string => candidates.find((r) => r.did === did)?.handle ?? "";
  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={t("Assign to Someone Registered")}
      closeLabel={t("Close")}
      error={err}
      actions={
        <>
          <Button onClick={close}>{t("Cancel")}</Button>
          <Button
            variant="primary"
            disabled={busy || target === ""}
            onClick={() =>
              void run(async () => {
                const res = await assign(seat.cid, target);
                if (!res.ok) throw new Error(res.error.messageKey);
              })
            }
          >
            {t("Assign", { $ctx: "Button: give this reserved visa to the person chosen" })}
          </Button>
        </>
      }
    >
      <p className="who-meta">
        {t("@{name} and its garden become theirs. They can keep their own handle or switch to it.", { name: seat.name })}
      </p>
      <input
        className="ui-field-box who-in"
        type="search"
        aria-label={t("Search people or paste a DID")}
        placeholder={t("Search people or paste a DID")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPicked("");
        }}
      />
      {target ? <AssignMatch did={target} handle={handleOf(target)} useName={useName} useAvatar={useAvatar} useFile={useFile} /> : null}
      {!picked && !typed && found.length ? (
        <ul className="who-rows who-pick">
          {found.map((r) => (
            <AssignCandidate
              key={r.did}
              did={r.did}
              handle={r.handle}
              guest={r.guest}
              useName={useName}
              useAvatar={useAvatar}
              useFile={useFile}
              onPick={setPicked}
              t={t}
            />
          ))}
        </ul>
      ) : null}
    </Sheet>
  );
}

function RevokeGardenSheet({
  tools,
  target,
  close,
}: {
  readonly tools: Tools;
  readonly target: { readonly did: string; readonly name: string; readonly handle: string };
  readonly close: () => void;
}): ReactNode {
  const { t, revokeGarden, toast, go } = tools;
  const [reason, setReason] = useState("");
  const { busy, err, run } = useRun(close);
  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={t("Take down {name}’s garden?", { name: target.handle ? `@${target.handle}` : target.name })}
      closeLabel={t("Close")}
      error={err}
      actions={
        <>
          <Button onClick={close}>{t("Cancel")}</Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const res = await revokeGarden(target.did, reason);
                if (!res.ok) throw new Error(res.error.messageKey);
                toast(t("Garden taken down and handle released."));
                if (target.did.startsWith("did:v02:")) go("/who");
              })
            }
          >
            {t("Take Down Garden")}
          </Button>
        </>
      }
    >
      <p className="who-meta">
        {target.handle
          ? t("The public garden page will be removed from the city and @{handle} will be released.", { handle: target.handle })
          : t("The public garden page will be removed from the city.")}
      </p>
      <input
        className="ui-field-box who-in"
        type="text"
        maxLength={160}
        aria-label={t("Reason (optional)")}
        placeholder={t("Reason (optional)")}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Sheet>
  );
}

function WithdrawSheet({ tools, seat, close }: { readonly tools: Tools; readonly seat: WhoSeat; readonly close: () => void }): ReactNode {
  const { t, withdraw, go } = tools;
  const { busy, err, run } = useRun(close);
  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={t("Withdraw @{name}?", { name: seat.name })}
      closeLabel={t("Close")}
      error={err}
      actions={
        <>
          <Button onClick={close}>{t("Cancel")}</Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const res = await withdraw(seat.cid);
                if (!res.ok) throw new Error(res.error.messageKey);
                go("/who");
              })
            }
          >
            {t("Withdraw", { $ctx: "Button: withdraw this reserved visa" })}
          </Button>
        </>
      }
    >
      <p className="who-meta">
        {t("The visa, the reservation of @{name} and the page hosted for it will be removed. This can’t be undone.", { name: seat.name })}
      </p>
    </Sheet>
  );
}
