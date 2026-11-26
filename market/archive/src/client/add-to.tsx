/* 「添加到…」 for one material or several (the design draft's 「⑤ 选择与「添加到…」」, decided 2026-11-26, after Are.na),
   opened from a block's page with its one block and from a wall's selection bar with those selected. Top to bottom: the
   blocks being added (up to three small pictures and 「n 件素材」; one block, its picture and its name), a search box,
   the places the person may add to in three groups (「我的专题」, 「活动」, 〈城名〉的专题; lib/pick.ts placesOf), each a
   row with its name, a short fact and a checkbox at the end, then 「或新建专题」 with 「新建并添加」, and 「完成」.
   A row's checkbox is ticked when every block is there, a dash when some are (lib/pick.ts markOf). Ticking adds those
   not there yet; unticking takes out those the person may take out and leaves the others. A block stays in the event it
   came from: a row where nothing can be taken out stays ticked and cannot be changed.
   On a wide screen the parts library's Sheet is a dialog in the middle, on a phone a sheet from the bottom. Focus starts
   in the search box; ↑ and ↓ go from row to row, Space and Enter tick. */
import { Sheet } from "@pol/ui-kit/sheet";
import { Check, Minus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, useId, useMemo, useRef, useState } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./face.ts";
import { KindIcon, nameOf, Square } from "./home.tsx";
import { mdLabel, wall } from "./lib/ev.ts";
import { type Mark, markOf, placesOf } from "./lib/pick.ts";

/** How many of the blocks being added are drawn at the top. */
const THUMBS = 3;

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

/** One place: its name, a fact (a topic's count and its owner when not the person's; an event's day in its zone), its checkbox. */
function Place({
  c,
  mark,
  fact,
  toggle,
  move,
  rowRef,
  t,
}: {
  readonly c: Chan;
  readonly mark: Mark;
  readonly fact: string;
  readonly toggle: () => void;
  readonly move: (by: 1 | -1) => void;
  readonly rowRef: Ref<HTMLButtonElement>;
  readonly t: T;
}): ReactNode {
  const id = useId();
  const keys = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    move(e.key === "ArrowDown" ? 1 : -1);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: the whole row is one checkbox that can be mixed and is ticked with Enter as well as Space
    <button
      type="button"
      role="checkbox"
      aria-checked={mark.on}
      aria-labelledby={`${id}-n`}
      aria-describedby={`${id}-f`}
      className="ar-to-row"
      disabled={mark.locked}
      data-chan={c.id}
      ref={rowRef}
      onClick={toggle}
      onKeyDown={keys}
    >
      <span className="ar-to-t">
        <b id={`${id}-n`}>{c.title || t("未命名")}</b> <small id={`${id}-f`}>{fact}</small>
      </span>
      <span className="ar-to-box" aria-hidden="true">
        {mark.on === "true" ? <Check /> : mark.on === "mixed" ? <Minus /> : null}
      </span>
    </button>
  );
}

export function AddTo({
  w,
  ids,
  names,
  face,
  close,
  toast,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly ids: readonly string[];
  readonly names: Names;
  readonly face: Pick<ArchiveFace, "connect" | "newChannel">;
  readonly close: () => void;
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const blocks = useMemo(() => ids.map((id) => w.blocks.get(id)).filter((b): b is Block => !!b), [ids, w]);
  const [q, setQ] = useState("");
  const [fresh, setFresh] = useState("");
  const find = useRef<HTMLInputElement | null>(null);
  /* The rows by place, to move the focus with ↑ and ↓ */
  const rows = useRef(new Map<string, HTMLButtonElement>());
  /* The places whose blocks are being added or taken out: a tick on one of them meanwhile does nothing */
  const busy = useRef(new Set<string>());
  if (!blocks.length) return null;
  const places = placesOf(w, q);
  const groups: readonly (readonly [string, string, readonly Chan[]])[] = [
    ["mine", t("我的专题"), places.mine],
    ["events", t("活动", { $ctx: "频道的种类标记" }), places.events],
    ["others", w.here ? t("{city}的专题", { city: w.here.name }) : t("专题"), places.others],
  ];
  const listed = [...places.mine, ...places.events, ...places.others];
  const marks = new Map(listed.map((c) => [c.id, markOf(blocks, c, w.me)]));
  /* ↑ and ↓ go through the rows that can be ticked; ↑ from the first goes back to the search box */
  const order = listed.filter((c) => !marks.get(c.id)?.locked).map((c) => c.id);
  const move = (from: string | null, by: 1 | -1): void => {
    const at = from === null ? -1 : order.indexOf(from);
    const next = order[at + by];
    if (next !== undefined) rows.current.get(next)?.focus();
    else if (by === -1) find.current?.focus();
  };
  const toggle = async (c: Chan, m: Mark): Promise<void> => {
    if (m.locked || busy.current.has(c.id)) return;
    busy.current.add(c.id);
    const on = m.on !== "true";
    try {
      for (const id of on ? m.add : m.out) await face.connect(c.id, id, on);
    } catch (x) {
      toast(said(x), true);
    } finally {
      busy.current.delete(c.id);
    }
  };
  const make = async (): Promise<void> => {
    const title = fresh.trim();
    if (!title) return;
    try {
      const id = await face.newChannel(title);
      for (const b of blocks) await face.connect(id, b.id, true);
      setFresh("");
    } catch (x) {
      toast(said(x), true);
    }
  };
  const factOf = (c: Chan): string => {
    if (c.kind === "event") return c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : "";
    const n = t("{n} 件", { n: c.list.length });
    return c.by === w.me ? n : `${c.byName || names.of(c.by)} · ${n}`;
  };
  const one = blocks.length === 1 ? blocks[0] : undefined;
  const search = t("搜索", { $ctx: "搜索框" });
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("添加到…", { $ctx: "按钮：把这件素材添加到别的活动或专题" })}
      closeLabel={t("完成")}
      closable={false}
      className="ar-sheet ar-to"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        find.current?.focus();
      }}
      actions={
        <div className="ar-sheet-acts">
          <button type="button" className="ar-slink" onClick={close}>
            {t("完成")}
          </button>
        </div>
      }
    >
      <div className="ar-to-what">
        <span className="ar-to-ths">
          {blocks.slice(0, THUMBS).map((b) => (
            <Square key={b.id} b={b} useFile={useFile} />
          ))}
        </span>
        <span className="ar-to-n">{one ? nameOf(one, undefined, t) : t("{n} 件素材", { n: blocks.length })}</span>
      </div>
      <label className="ar-to-find">
        <KindIcon k="search" />
        <input
          ref={find}
          placeholder={search}
          autoComplete="off"
          aria-label={search}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            move(null, 1);
          }}
        />
      </label>
      {listed.length ? (
        groups.map(([key, label, list]) =>
          list.length ? (
            <section key={key} className="ar-to-g">
              <h3>{label}</h3>
              {list.map((c) => {
                const m = marks.get(c.id) ?? markOf(blocks, c, w.me);

                return (
                  <Place
                    key={c.id}
                    c={c}
                    mark={m}
                    fact={factOf(c)}
                    toggle={() => void toggle(c, m)}
                    move={(by) => move(c.id, by)}
                    rowRef={(el) => {
                      if (el) rows.current.set(c.id, el);
                      else rows.current.delete(c.id);
                    }}
                    t={t}
                  />
                );
              })}
            </section>
          ) : null,
        )
      ) : (
        <p className="ar-sheet-meta">{t("暂无可添加的活动或专题")}</p>
      )}
      <div className="ar-to-new">
        <input
          className="ar-sheet-in"
          placeholder={t("或新建专题")}
          maxLength={80}
          autoComplete="off"
          aria-label={t("专题名称")}
          value={fresh}
          onChange={(e) => setFresh(e.target.value)}
        />
        <button type="button" className="ar-sbtn" onClick={() => void make()}>
          {t("新建并添加")}
        </button>
      </div>
    </Sheet>
  );
}
