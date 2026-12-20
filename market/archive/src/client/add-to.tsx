import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Check, Minus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, useId, useMemo, useRef, useState } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { KindIcon, nameOf, Square } from "./home.tsx";
import { mdLabel, wall } from "./lib/ev.ts";
import { type Mark, markOf, placesOf } from "./lib/pick.ts";
import type { ArchiveFace, ArchiveProps, Names, T } from "./store.ts";

const THUMBS = 3;

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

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
        <b id={`${id}-n`}>{c.title || t("No name")}</b> <small id={`${id}-f`}>{fact}</small>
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
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<{ id: string; remaining: string[] }>();
  const pending = useRef(false);
  const find = useRef<HTMLInputElement | null>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const busy = useRef(new Set<string>());
  if (!blocks.length) return null;
  const places = placesOf(w, q);
  const groups: readonly (readonly [string, string, readonly Chan[]])[] = [
    ["mine", t("My Collections"), places.mine],
    ["events", t("Events", { $ctx: "Channel type tag" }), places.events],
    ["community", w.here ? t("Collections in {city}", { city: w.here.name }) : t("Collections"), places.community],
    ["others", t("Collections"), places.others],
  ];
  const listed = groups.flatMap(([, , list]) => list);
  const marks = new Map(listed.map((c) => [c.id, markOf(blocks, c, w.me)]));
  const order = listed.filter((c) => !marks.get(c.id)?.locked).map((c) => c.id);
  const move = (from: string | null, by: 1 | -1): void => {
    const at = from === null ? -1 : order.indexOf(from);
    const next = order[at + by];
    if (next !== undefined) rows.current.get(next)?.focus();
    else if (by === -1) find.current?.focus();
  };
  const toggle = async (c: Chan, m: Mark): Promise<void> => {
    if (m.locked || pending.current || busy.current.has(c.id)) return;
    if (retry?.id === c.id) {
      setRetry(undefined);
      setError("");
      setFresh("");
    }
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
    if (!title || pending.current) return;
    pending.current = true;
    setCreating(true);
    setError("");
    let id = retry?.id;
    const remaining = retry?.remaining ?? blocks.map((b) => b.id);
    let added = 0;
    try {
      id ??= await face.newChannel(title);
      for (const block of remaining) {
        await face.connect(id, block, true);
        added++;
      }
      setFresh("");
      setRetry(undefined);
      setQ("");
    } catch (x) {
      if (id) setRetry({ id, remaining: remaining.slice(added) });
      setError(said(x));
    } finally {
      pending.current = false;
      setCreating(false);
    }
  };
  const factOf = (c: Chan): string => {
    if (c.kind === "event") return c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : "";
    return t("{n, plural, one {# item} other {# items}}", { n: c.list.length });
  };
  const one = blocks.length === 1 ? blocks[0] : undefined;
  const search = t("Search", { $ctx: "Search field" });
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on && !pending.current) close();
      }}
      title={t("Add To…", { $ctx: "Button: add this item to other events or collections" })}
      closeLabel={t("Done")}
      closable={false}
      className="ar-sheet ar-to"
      {...(error ? { error } : {})}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        find.current?.focus();
      }}
      actions={
        <div className="ar-sheet-acts">
          <button type="button" className="ar-slink" disabled={creating} onClick={close}>
            {t("Done")}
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
        <span className="ar-to-n">
          {one ? nameOf(one, undefined, t) : t("{n, plural, one {# item} other {# items}}", { $ctx: "item count label", n: blocks.length })}
        </span>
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
                    mark={creating ? { ...m, locked: true } : m}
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
        <p className="ar-sheet-meta">{t("No events or collections to add to")}</p>
      )}
      <div className="ar-to-new">
        <input
          className="ar-sheet-in"
          placeholder={t("Or create a collection")}
          maxLength={80}
          autoComplete="off"
          aria-label={t("Collection name")}
          value={fresh}
          disabled={creating}
          onChange={(e) => {
            setFresh(e.target.value);
            setError("");
            setRetry(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void make();
          }}
        />
        <Button disabled={creating || !fresh.trim()} onClick={() => void make()}>
          {creating ? t("Saving…") : retry ? t("Try Again") : t("Create and Add")}
        </Button>
      </div>
    </Sheet>
  );
}
