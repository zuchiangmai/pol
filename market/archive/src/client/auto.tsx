import { Sheet } from "@pol/ui-kit/sheet";
import { Check } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { Archive } from "../model.ts";
import type { ArchiveFace, T } from "./face.ts";
import { KindIcon } from "./home.tsx";
import { autoEventsOf, autoTagsOf, hasTag } from "./lib/auto.ts";
import { mdLabel, wall } from "./lib/ev.ts";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

/** The sheet in which a topic's creator (a set's coordinator) chooses the events and the tags it collects from by itself; saved with none, it collects nothing. */
export function AutoSheet({
  w,
  chan,
  face,
  close,
  t,
}: {
  readonly w: Archive;
  readonly chan: string;
  readonly face: Pick<ArchiveFace, "autoCollect">;
  readonly close: () => void;
  readonly t: T;
}): ReactNode {
  const c = w.chans.get(chan);
  const [events, setEvents] = useState<ReadonlySet<string>>(() => new Set(c?.auto?.events ?? []));
  const [tags, setTags] = useState<readonly string[]>(() => c?.auto?.tags ?? []);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const find = useRef<HTMLInputElement | null>(null);
  if (!c) return null;
  const list = autoEventsOf(w, events, q);
  const offered = autoTagsOf(w, tags);
  const flip = (id: string): void =>
    setEvents((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pick = (tag: string): void =>
    setTags((was) => (hasTag(was, tag) ? was.filter((x) => x.toLowerCase() !== tag.toLowerCase()) : [...was, tag]));
  const save = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await face.autoCollect(c.id, [...events], tags);
      close();
    } catch (x) {
      setErr(said(x));
      setBusy(false);
    }
  };
  const search = t("Search", { $ctx: "Search field" });
  const tagsLabel = t("Tags", { $ctx: "Auto-collect sheet: the tags of the city's events" });
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("Auto-Collect", { $ctx: "Sheet title: choose the events and tags a collection collects from by itself" })}
      closeLabel={t("Cancel")}
      closable={false}
      className="ar-sheet"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        find.current?.focus();
      }}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ar-sheet-acts">
          <button type="button" className="ar-sbtn primary" data-yes disabled={busy} onClick={() => void save()}>
            {t("Save")}
          </button>
          <button type="button" className="ar-slink" onClick={close}>
            {t("Cancel")}
          </button>
        </div>
      }
    >
      <div className="ar-auto">
        <section className="ar-to-g ar-auto-evs">
          <h3>{t("Events", { $ctx: "Channel type tag" })}</h3>
          <label className="ar-to-find">
            <KindIcon k="search" />
            <input
              ref={find}
              placeholder={search}
              autoComplete="off"
              aria-label={search}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <div className="ar-auto-list">
            {list.length ? (
              list.map((x) => {
                const on = events.has(x.id);
                return (
                  // biome-ignore lint/a11y/useSemanticElements: the whole row is one checkbox, as in 添加到 (add-to.tsx)
                  <button
                    key={x.id}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    className="ar-to-row"
                    data-chan={x.id}
                    onClick={() => flip(x.id)}
                  >
                    <span className="ar-to-t">
                      <b>{x.title || t("No name")}</b> <small>{x.ev ? mdLabel(wall(x.ev.start, x.ev.tz)) : ""}</small>
                    </span>
                    <span className="ar-to-box" aria-hidden="true">
                      {on ? <Check /> : null}
                    </span>
                  </button>
                );
              })
            ) : (
              <p className="ar-sheet-meta">{t("No events")}</p>
            )}
          </div>
        </section>
        <section className="ar-to-g ar-auto-tags">
          <h3>{tagsLabel}</h3>
          {offered.length ? (
            <fieldset className="ar-tag-chips" aria-label={tagsLabel}>
              {offered.map((tag) => {
                const on = hasTag(tags, tag);
                return (
                  <button key={tag} type="button" className={`ar-tag-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => pick(tag)}>
                    #{tag}
                  </button>
                );
              })}
            </fieldset>
          ) : (
            <p className="ar-sheet-meta">{t("No event has a tag yet")}</p>
          )}
        </section>
      </div>
    </Sheet>
  );
}
