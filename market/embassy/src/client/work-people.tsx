import { fmt } from "@pol/ui/helpers";
import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Desk, personSegment, resolvePersonSegment } from "./face.ts";
import { ancestors, branchSize, DAY, type Lineage, lineage, type Resident, residents, toCsv } from "./lib/people.ts";
import { motionsOf } from "./lib/polis.ts";
import { acct, Editable, Face, Head, Ico, RoleTags, roles, sinceText, viaLine, viaTag, when } from "./parts.tsx";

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

export function People({ desk, item }: { readonly desk: Desk; readonly item: string }): ReactNode {
  const { c, t, names, base, props } = desk;
  const q = props.useStore((s) => s.peopleQuery);
  const f = props.useStore((s) => s.peopleFilter);
  const sort = props.useStore((s) => s.peopleSort);
  const now = Date.now();
  const all = useMemo((): Shown[] => residents(c).map((p) => ({ ...p, name: names.of(p.id) })), [c, names]);
  const tree = useMemo(() => lineage(c), [c]);
  const settles = (p: Resident): boolean => p.via.kind !== "found" && now - p.at < 30 * DAY;
  const n = {
    coord: all.filter((p) => p.role === "coord").length,
    curator: all.filter((p) => p.curator).length,
    inviter: all.filter((p) => p.inviter).length,
    settle: all.filter(settles).length,
  };
  const needle = q.trim().toLowerCase().replace(/\s+/g, "");
  const shown = all
    .filter((p) =>
      f === "coord" ? p.role === "coord" : f === "curator" ? p.curator : f === "inviter" ? p.inviter : f === "settle" ? settles(p) : true,
    )
    .filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.id.startsWith(needle))
    .sort(sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.at - a.at);
  const body = useRef<HTMLDivElement>(null);
  const [from, to] = useWindow(body, desk.scroller, shown.length);
  const resolvedId = item
    ? resolvePersonSegment(
        item,
        all.map((p) => p.id),
        names,
      )
    : undefined;
  const sel = (resolvedId ? all.find((p) => p.id === resolvedId) : undefined) ?? null;
  const exportCsv = (): void => {
    const rows = [
      [t("Name"), t("Account"), t("Role"), t("Joined"), t("How they joined")],
      ...shown.map((p) => [
        p.name,
        p.id.slice(0, 16),
        fmt.list(roles(t, p)),
        new Date(p.at).toISOString().slice(0, 10),
        viaLine(t, names, p),
      ]),
    ];
    props.download(`${c.name}.csv`, toCsv(rows), "text/csv;charset=utf-8");
  };
  const chips: readonly (readonly [string, string, number])[] = [
    ["all", t("All"), all.length],
    ["settle", t("Settling in", { $ctx: "Resident filter: joined within the last 30 days" }), n.settle],
    ["inviter", t("Inviter"), n.inviter],
    ["curator", t("Curator"), n.curator],
    ["coord", t("Coordinator"), n.coord],
  ];
  return (
    <div className="em-split" data-item={sel ? "1" : ""}>
      <div className="em-listcol">
        <Head title={t("Residents")} sub={fmt.number(all.length)}>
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
              {shown.slice(from, to).map((p, k) => (
                <a
                  key={p.id}
                  href={`${base}/people/${personSegment(c, names, p.id)}`}
                  className={`em-tr${sel && sel.id === p.id ? " on" : ""}`}
                  style={{ top: (from + k) * ROW }}
                  aria-current={sel && sel.id === p.id ? "true" : undefined}
                >
                  <span className="c-name">
                    <Face id={p.id} size={32} />
                    <span className="grow">
                      <b>{p.name}</b>
                      <span className="c-acct mono">{acct(p.id)}</span>
                      <span className="c-sub">{[when(p.at), viaLine(t, names, p)].filter(Boolean).join(SEP)}</span>
                    </span>
                  </span>
                  <span className="c-role">
                    <RoleTags t={t} p={p} />
                  </span>
                  <span className="c-at">{when(p.at)}</span>
                  <span className="c-by">
                    {p.via.kind === "found" ? null : (
                      <>
                        <Face id={p.via.by} size={20} />
                        <span className="grow">{names.of(p.via.by)}</span>
                        <span className="em-tag">{viaTag(t, p.via.kind)}</span>
                      </>
                    )}
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <p className="em-empty">{t("No results")}</p>
          )}
        </div>
      </div>
      {sel ? <Person desk={desk} p={sel} tree={tree} /> : null}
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
  const coordMotion = motionsOf(c).find((m) => m.kind === "coord" && m.who === p.id);
  const removal = motionsOf(c).find((m) => m.kind === "remove" && m.who === p.id);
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
          {steward && !removal?.votes.has(desk.me) ? (
            <button type="button" className="em-b ghost" onClick={() => open({ kind: "removeResident", who: p.id })}>
              {t("Remove from City", { $ctx: "Button: a coordinator proposes or confirms that this resident leave the city" })}
            </button>
          ) : null}
          {steward ? (
            <button type="button" className="em-b ghost" onClick={() => open({ kind: "rekeyFor", from: p.id })}>
              {t("Change Identity", { $ctx: "Button: this person lost their identity; replace it with a newly created one" })}
            </button>
          ) : null}
        </div>
      )}
    </aside>
  );
}
