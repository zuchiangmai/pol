import { fmt } from "@pol/ui/helpers";
import { isSeatDid } from "@pol/zu";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EmbassyVisitor } from "../model.ts";
import { ancestors, branchSize, DAY, type Lineage, lineage, type Resident, residents, toCsv } from "../people.ts";
import { motionsOf } from "../polis.ts";
import { acct, Editable, Face, Head, Ico, RoleTags, roles, sinceText, viaLine, viaTag, when } from "./parts.tsx";
import { type Desk, personSegment, resolvePersonSegment, type T } from "./types.ts";

const SEP = " · ";

const ROW = 60;
function useWindow(ref: RefObject<HTMLElement | null>, scroller: Desk["scroller"], count: number): readonly [number, number] {
  const [range, setRange] = useState<readonly [number, number]>([0, Math.min(count, 30)]);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = scroller.ref.current;
    if (!el || !box) return;
    const update = (): void => {
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(-top / ROW) - 10);
      const last = Math.min(count, Math.ceil((box.clientHeight - top) / ROW) + 10);
      setRange((r) => (r[0] === first && r[1] === last ? r : [first, last]));
    };
    update();
    const off = scroller.onScroll(update);
    const ro = new ResizeObserver(update);
    ro.observe(box);
    return () => {
      off();
      ro.disconnect();
    };
  }, [count, ref, scroller]);
  return range;
}

type Shown = Resident & { readonly name: string };

interface ShownVisitor extends EmbassyVisitor {
  readonly name: string;
}

type Entry =
  | { readonly kind: "resident"; readonly id: string; readonly name: string; readonly at: number; readonly resident: Shown }
  | { readonly kind: "visitor"; readonly id: string; readonly name: string; readonly at: number; readonly visitor: ShownVisitor };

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

export function People({ desk, item }: { readonly desk: Desk; readonly item: string }): ReactNode {
  const { c, t, names, base, props } = desk;
  const q = props.useStore((s) => s.peopleQuery);
  const f = props.useStore((s) => s.peopleFilter);
  const sort = props.useStore((s) => s.peopleSort);
  const storedVisitors = props.useEmbassy((s) => s.visitors);
  const quotaState = props.useQuota((s) => s);
  const readQuota = props.readQuota;
  useEffect(() => {
    if (desk.steward && quotaState.offered && !quotaState.answered) void readQuota().catch(() => undefined);
  }, [desk.steward, quotaState.offered, quotaState.answered, readQuota]);
  const now = Date.now();
  const all = useMemo((): Shown[] => residents(c).map((p) => ({ ...p, name: names.of(p.id) })), [c, names]);
  const visitors = useMemo((): ShownVisitor[] => {
    const byId = new Map<string, { handle: string; garden: boolean; services: Set<string>; at: number }>();
    for (const v of storedVisitors ?? []) {
      if (c.members.has(v.id)) continue;
      byId.set(v.id, { handle: v.handle, garden: v.garden, services: new Set(v.services), at: v.at });
    }
    for (const qp of quotaState.people) {
      if (qp.resident || c.members.has(qp.did) || qp.did === c.id) continue;
      const had = byId.get(qp.did) ?? { handle: names.handle?.(qp.did) ?? "", garden: false, services: new Set<string>(), at: 0 };
      for (const m of qp.full) {
        const svc = m.split(".")[0];
        if (svc) had.services.add(svc);
      }
      if (qp.monthMicros > 0 || qp.grants > 0) had.services.add("services");
      if (had.services.size === 0) had.services.add("storage");
      byId.set(qp.did, had);
    }
    return [...byId.entries()]
      .map(
        ([id, v]): ShownVisitor => ({
          id,
          handle: v.handle || (names.handle?.(id) ?? ""),
          garden: v.garden,
          services: [...v.services].sort(),
          at: v.at,
          name: names.of(id),
        }),
      )
      .sort((a, b) => Number(b.garden) - Number(a.garden) || b.at - a.at || a.name.localeCompare(b.name));
  }, [c.id, c.members, names, quotaState.people, storedVisitors]);
  const entries = useMemo(
    (): Entry[] => [
      ...all.map((resident): Entry => ({ kind: "resident", id: resident.id, name: resident.name, at: resident.at, resident })),
      ...visitors.map((visitor): Entry => ({ kind: "visitor", id: visitor.id, name: visitor.name, at: visitor.at, visitor })),
    ],
    [all, visitors],
  );
  const tree = useMemo(() => lineage(c), [c]);
  const settles = (p: Resident): boolean => p.via.kind !== "found" && !isSeatDid(p.id) && now - p.at < 30 * DAY;
  const n = {
    coord: all.filter((p) => p.role === "coord").length,
    curator: all.filter((p) => p.curator).length,
    inviter: all.filter((p) => p.inviter).length,
    settle: all.filter(settles).length,
    visitor: visitors.length,
  };
  const needle = q.trim().toLowerCase().replace(/\s+/g, "");
  const shown = entries
    .filter((e) => {
      if (f === "visitor") return e.kind === "visitor";
      if (f === "all") return true;
      if (e.kind !== "resident") return false;
      const p = e.resident;
      return f === "coord"
        ? p.role === "coord"
        : f === "curator"
          ? p.curator
          : f === "inviter"
            ? p.inviter
            : f === "settle"
              ? settles(p)
              : true;
    })
    .filter((e) => {
      if (!needle) return true;
      const handle = e.kind === "visitor" ? e.visitor.handle : (names.handle?.(e.id) ?? "");
      return e.name.toLowerCase().includes(needle) || e.id.toLowerCase().includes(needle) || handle.toLowerCase().includes(needle);
    })
    .sort(sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.at - a.at);
  const body = useRef<HTMLDivElement>(null);
  const [from, to] = useWindow(body, desk.scroller, shown.length);
  const allIds = useMemo(() => entries.map((e) => e.id), [entries]);
  const resolvedId = item
    ? (resolvePersonSegment(item, allIds, names) ?? (allIds.includes(decodeURIComponent(item)) ? decodeURIComponent(item) : undefined))
    : undefined;
  const sel = (resolvedId ? entries.find((e) => e.id === resolvedId) : undefined) ?? null;
  const exportCsv = (): void => {
    const rows = [
      [t("Name"), t("Account"), t("Role"), t("Joined"), t("How they joined")],
      ...shown.map((e) =>
        e.kind === "resident"
          ? [
              e.name,
              e.id.slice(0, 16),
              fmt.list(roles(t, e.resident)),
              new Date(e.resident.at).toISOString().slice(0, 10),
              viaLine(t, names, e.resident),
            ]
          : [
              e.name,
              e.id.slice(0, 16),
              t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" }),
              e.at ? new Date(e.at).toISOString().slice(0, 10) : "",
              fmt.list(e.visitor.services.map((s) => serviceWord(t, s))),
            ],
      ),
    ];
    props.download(`${c.name}.csv`, toCsv(rows), "text/csv;charset=utf-8");
  };
  const chips: readonly (readonly [string, string, number])[] = [
    ["all", t("All"), entries.length],
    ["settle", t("Settling in", { $ctx: "Resident filter: joined within the last 30 days" }), n.settle],
    ["inviter", t("Inviter"), n.inviter],
    ["curator", t("Curator"), n.curator],
    ["coord", t("Coordinator"), n.coord],
    ["visitor", t("Visitors", { $ctx: "Filter: non-resident visitors associated with city services or gardens" }), n.visitor],
  ];
  return (
    <div className="em-split" data-item={sel ? "1" : ""}>
      <div className="em-listcol">
        <Head title={t("Residents")} sub={fmt.number(entries.length)}>
          <button type="button" className="em-b ghost" onClick={exportCsv}>
            <Ico name="download" size={18} />
            <span className="em-hide">{t("Export List")}</span>
          </button>
        </Head>
        <div className="em-tools">
          <label className="em-search">
            <Ico name="search" size={18} />
            <input
              type="search"
              value={q}
              onChange={(e) => props.actions.setPeopleQuery(e.target.value)}
              placeholder={t("Search names or accounts")}
              aria-label={t("Search names or accounts")}
            />
          </label>
          <div className="em-chips">
            {chips.map(([k, label, count]) => (
              <button
                key={k}
                type="button"
                className={`em-chip${f === k ? " on" : ""}`}
                aria-pressed={f === k}
                onClick={() => props.actions.setPeopleFilter(k)}
              >
                {label}
                <i>{fmt.number(count)}</i>
              </button>
            ))}
          </div>
          <select className="em-sort" value={sort} onChange={(e) => props.actions.setPeopleSort(e.target.value)} aria-label={t("Sort")}>
            <option value="new">{t("Newest first")}</option>
            <option value="name">{t("By name")}</option>
          </select>
        </div>
        <div className="em-card em-flush em-table">
          <div className="em-th">
            <span>{t("Residents")}</span>
            <span>{t("Role")}</span>
            <span>{t("Joined")}</span>
            <span>{t("Admitted by")}</span>
          </div>
          {shown.length ? (
            <div className="em-tbody" ref={body} style={{ height: shown.length * ROW }}>
              {shown.slice(from, to).map((e, k) => {
                const seg = e.kind === "resident" ? personSegment(c, names, e.id) : encodeURIComponent(e.id);
                return (
                  <a
                    key={e.id}
                    href={`${base}/people/${seg}`}
                    className={`em-tr${sel && sel.id === e.id ? " on" : ""}`}
                    style={{ top: (from + k) * ROW }}
                    aria-current={sel && sel.id === e.id ? "true" : undefined}
                  >
                    <span className="c-name">
                      <Face id={e.id} size={32} />
                      <span className="grow">
                        <b>{e.name}</b>
                        <span className="c-acct mono">
                          {e.kind === "visitor" && e.visitor.handle ? `@${e.visitor.handle}` : acct(e.id)}
                        </span>
                        <span className="c-sub">
                          {e.kind === "resident"
                            ? [when(e.resident.at), viaLine(t, names, e.resident)].filter(Boolean).join(SEP)
                            : fmt.list(e.visitor.services.map((s) => serviceWord(t, s)))}
                        </span>
                      </span>
                    </span>
                    <span className="c-role">
                      {e.kind === "resident" ? (
                        <RoleTags t={t} p={e.resident} />
                      ) : (
                        <span className="em-tag guest">{t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" })}</span>
                      )}
                    </span>
                    <span className="c-at">{e.at ? when(e.at) : "—"}</span>
                    <span className="c-by">
                      {e.kind === "resident" ? (
                        e.resident.via.kind === "found" ? null : (
                          <>
                            <Face id={e.resident.via.by} size={20} />
                            <span className="grow">{names.of(e.resident.via.by)}</span>
                            <span className="em-tag">{viaTag(t, e.resident.via.kind)}</span>
                          </>
                        )
                      ) : (
                        <span className="grow">{fmt.list(e.visitor.services.map((s) => serviceWord(t, s)))}</span>
                      )}
                    </span>
                  </a>
                );
              })}
            </div>
          ) : (
            <p className="em-empty">{t("No results")}</p>
          )}
        </div>
      </div>
      {sel ? (
        sel.kind === "resident" ? (
          <Person key={sel.id} desk={desk} p={sel.resident} tree={tree} />
        ) : (
          <VisitorDetail key={sel.id} desk={desk} v={sel.visitor} />
        )
      ) : null}
    </div>
  );
}

function LineageNode({
  base,
  c,
  names,
  id,
  sub,
  on,
}: {
  readonly base: string;
  readonly c: Desk["c"];
  readonly names: Desk["names"];
  readonly id: string;
  readonly sub?: string;
  readonly on?: boolean;
}): ReactNode {
  return (
    <a className={`em-node${on ? " on" : ""}`} href={`${base}/people/${personSegment(c, names, id)}`}>
      <Face id={id} size={24} />
      <span>{names.of(id)}</span>
      {sub ? <i>{sub}</i> : null}
    </a>
  );
}

function Person({ desk, p, tree }: { readonly desk: Desk; readonly p: Shown; readonly tree: Lineage }): ReactNode {
  const { c, t, names, base, steward, closed, props, open, run } = desk;
  const me = p.id === desk.me;
  const now = Date.now();
  const up = ancestors(tree, p.id);
  const kids = tree.kids.get(p.id) ?? [];
  const total = branchSize(tree, p.id);
  const coordMotion = motionsOf(c, now).find((m) => m.kind === "coord" && m.who === p.id);
  const removal = motionsOf(c, now).find((m) => m.kind === "remove" && m.who === p.id);
  return (
    <aside className="em-card em-detail">
      <div className="em-dtop">
        <a
          className="em-x"
          href={`${base}/people`}
          data-up=""
          aria-label={t("Close")}
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            if (props.up) props.up(`${base}/people`);
            else props.go(`${base}/people`);
          }}
        >
          <Ico name="x" size={18} />
        </a>
      </div>
      <div className="em-who-big">
        <Face id={p.id} size={64} />
        <span>
          <b>
            {steward && !me && !closed ? (
              <Editable
                value={names.of(p.id)}
                onSave={async (v) => (v ? props.rename(p.id, v) : false)}
                ph={t("Name", { $ctx: "Resident's name: coordinators edit it for them here" })}
                max={40}
                t={t}
              />
            ) : (
              p.name
            )}
          </b>
          <span className="mono">{acct(p.id)}</span>
        </span>
      </div>
      {roles(t, p).length || coordMotion || removal ? (
        <div className="em-rolelinks">
          {p.role === "coord" ? (
            <a className="em-tag solid" href={`${base}/coords`}>
              {t("Coordinator")}
            </a>
          ) : null}
          {p.inviter ? (
            <a className="em-tag on" href={`${base}/grants`}>
              {t("Inviter")}
            </a>
          ) : null}
          {p.curator ? (
            <a className="em-tag on" href={`${base}/grants`}>
              {t("Curator")}
            </a>
          ) : null}
          {coordMotion ? (
            <a className="em-tag seal" href={`${base}/council`}>
              {coordMotion.on ? t("Nominated as coordinator · vote open") : t("Stepping down · vote open")}
            </a>
          ) : null}
          {removal ? (
            <a className="em-tag seal" href={`${base}/council`}>
              {t("Removal · vote open", { $ctx: "Resident tag: coordinators are voting on removing this person from the city" })}
            </a>
          ) : null}
        </div>
      ) : null}
      <dl className="em-dl">
        <dt>{t("Joined")}</dt>
        <dd>
          {when(p.at)}
          {p.via.kind === "found" ? "" : `${SEP}${sinceText(t, p.at, now)}`}
        </dd>
        {p.via.kind === "found" ? null : (
          <>
            <dt>{t("How they joined")}</dt>
            <dd>{viaLine(t, names, p)}</dd>
          </>
        )}
      </dl>
      <section className="em-tree">
        <h4 className="em-h4">
          {t("Lineage", { $ctx: "Resident details: who brought this person in and whom they brought in" })}
          {total ? `${SEP}${t("{n} joined through them", { n: total })}` : ""}
        </h4>
        {up.length ? (
          <div className="em-up">
            {up.map((id) => (
              <span key={id} className="em-up-step">
                <LineageNode base={base} c={c} names={names} id={id} />
                <Ico name="arrow" size={14} />
              </span>
            ))}
            <LineageNode base={base} c={c} names={names} id={p.id} on />
          </div>
        ) : (
          <div className="em-up">
            <LineageNode
              base={base}
              c={c}
              names={names}
              id={p.id}
              on
              sub={p.via.kind === "found" ? t("Founder", { $ctx: "Lineage: this person founded the city" }) : ""}
            />
          </div>
        )}
        {kids.length ? (
          <div className="em-kids">
            {kids.slice(0, 8).map((k) => {
              const n = branchSize(tree, k.id);
              return <LineageNode key={k.id} base={base} c={c} names={names} id={k.id} sub={n ? `+${n}` : sinceText(t, k.at, now)} />;
            })}
            {kids.length > 8 ? <span className="em-more-n">{t("{n} more", { n: kids.length - 8 })}</span> : null}
          </div>
        ) : null}
      </section>
      {(() => {
        const handle = names.handle?.(p.id);
        const gardenHref = handle ? `/@${handle}` : me ? "/garden" : undefined;
        return gardenHref ? (
          <a className="em-more" href={gardenHref}>
            <Ico name="globe" size={17} />
            {me ? t("Garden") : t("View Garden")}
          </a>
        ) : null;
      })()}
      {me || (!p.admit && !steward) ? null : closed ? (
        <p className="em-quiet em-closed">{t("This city has closed. Nothing here can be changed.")}</p>
      ) : (
        <div className="em-actions">
          {p.admit ? (
            <button type="button" className="em-b" onClick={run(() => props.visa(p.id))}>
              {t("Visa code")}
            </button>
          ) : null}
          {steward ? (
            <button type="button" className="em-b" onClick={() => props.go(`/who/${encodeURIComponent(p.id)}`)}>
              {t("Manage in who")}
            </button>
          ) : null}
          {steward ? (
            <button type="button" className="em-b ghost" onClick={() => props.go(`${base}/quota/people/${encodeURIComponent(p.id)}`)}>
              {t("View Quota")}
            </button>
          ) : null}
          {steward && !removal?.votes.has(desk.me) ? (
            <button type="button" className="em-b ghost" onClick={() => open({ kind: "removeResident", who: p.id })}>
              {t("Remove from City", { $ctx: "Button: a coordinator proposes or confirms that this resident leave the city" })}
            </button>
          ) : null}
          {steward && !isSeatDid(p.id) ? (
            <button type="button" className="em-b ghost" onClick={() => open({ kind: "rekeyFor", from: p.id })}>
              {t("Change Identity", { $ctx: "Button: this person lost their identity; replace it with a newly created one" })}
            </button>
          ) : null}
        </div>
      )}
    </aside>
  );
}

function VisitorDetail({ desk, v }: { readonly desk: Desk; readonly v: ShownVisitor }): ReactNode {
  const { c, t, base, steward, closed, props, open, run } = desk;
  const pendingJoin = c.pending.find((j) => j.by === v.id);
  const handle = v.handle || (desk.names.handle?.(v.id) ?? "");
  return (
    <aside className="em-card em-detail">
      <div className="em-dtop">
        <a
          className="em-x"
          href={`${base}/people`}
          data-up=""
          aria-label={t("Close")}
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            if (props.up) props.up(`${base}/people`);
            else props.go(`${base}/people`);
          }}
        >
          <Ico name="x" size={18} />
        </a>
      </div>
      <div className="em-who-big">
        <Face id={v.id} size={64} />
        <span>
          <b>{v.name}</b>
          <span className="mono">{handle ? `@${handle}` : acct(v.id)}</span>
        </span>
      </div>
      <div className="em-rolelinks">
        <span className="em-tag guest">{t("Visitor", { $ctx: "Quota: someone with a count who is not a resident" })}</span>
      </div>
      <dl className="em-dl">
        <dt>{t("Role")}</dt>
        <dd>{t("Visitor (not a resident)")}</dd>
        <dt>{t("Connected services")}</dt>
        <dd>{v.services.length ? fmt.list(v.services.map((s) => serviceWord(t, s))) : "—"}</dd>
        {v.at ? (
          <>
            <dt>{t("Last active")}</dt>
            <dd>{when(v.at)}</dd>
          </>
        ) : null}
      </dl>
      {handle ? (
        <a className="em-more" href={`/@${handle}`}>
          <Ico name="globe" size={17} />
          {t("View Garden")}
        </a>
      ) : null}
      <div className="em-actions">
        <button type="button" className="em-b" onClick={() => props.go(`/who/${encodeURIComponent(v.id)}`)}>
          {t("Manage in who")}
        </button>
        <button type="button" className="em-b ghost" onClick={() => props.go(`${base}/quota/people/${encodeURIComponent(v.id)}`)}>
          {t("View Quota")}
        </button>
        {steward && !closed && pendingJoin ? (
          <button type="button" className="em-b primary" onClick={run(() => props.admit(pendingJoin))}>
            {t("Approve")}
          </button>
        ) : null}
        {steward && !closed && props.revokeGarden && (v.garden || handle) ? (
          <button type="button" className="em-b ghost attn" onClick={() => open({ kind: "revokeGarden", did: v.id, name: v.name, handle })}>
            {t("Take Down Garden")}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
