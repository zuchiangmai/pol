import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Tray } from "./add.tsx";
import type { IntakeItem } from "./lib/intake.ts";
import { applyTidy, clearTidy, type TidyResult, tidyBusy, tidyTodo } from "./lib/tidy.ts";
import type { T } from "./store.ts";

export type TidyApi = {
  readonly on: boolean;
  readonly setOn: (on: boolean) => void;
  readonly able: (chanId: string) => boolean;
  readonly run: (chanId: string, items: IntakeItem[], texts: ReadonlyMap<string, string>, ok: () => boolean) => Promise<TidyResult | null>;
  readonly firstPage: (file: File) => Promise<string>;
};

const QUIET = 1500;
const LONGEST = 12000;

export function TidyFooter({ api, items, priv, dest, update, t }: Tray & { readonly api: TidyApi; readonly t: T }): ReactNode {
  const [on, setOn] = useState(api.on);
  const able = api.able(dest) && items.some((x) => x.kind === "link" || x.kind === "file");
  const live = on && able && !priv;
  const liveRef = useRef(live);
  liveRef.current = live;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const destRef = useRef(dest);
  destRef.current = dest;
  const done = useRef(new Set<string>());
  const since = useRef(0);
  const texts = useRef(new Map<string, string>());
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  useEffect(() => {
    if (live) return;
    done.current.clear();
    update(clearTidy);
  }, [live, update]);

  const run = async (): Promise<void> => {
    const todo = tidyTodo(itemsRef.current, done.current);
    if (!todo.length || !liveRef.current) return;
    const ids = todo.map((x) => x.id);
    for (const id of ids) done.current.add(id);
    update((xs) => tidyBusy(xs, ids));
    for (const x of todo) if (x.kind === "file" && x.file && !texts.current.has(x.id)) texts.current.set(x.id, await api.firstPage(x.file));
    const ok = () => alive.current && liveRef.current;
    let got: TidyResult | null = null;
    if (ok()) {
      try {
        got = await api.run(destRef.current, todo, texts.current, ok);
      } catch {
        got = null;
      }
    }
    if (!alive.current) return;
    update((xs) => {
      const ys = tidyBusy(xs, ids, false);
      return got && liveRef.current ? applyTidy(ys, got) : ys;
    });
  };

  const shape = items.map((x) => x.id + (x.loading ? "~" : "")).join(" ");
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    void shape;
    if (!live || !tidyTodo(itemsRef.current, done.current).length) {
      since.current = 0;
      return;
    }
    if (!since.current) since.current = Date.now();
    const wait = itemsRef.current.some((x) => x.loading) ? Math.max(QUIET, since.current + LONGEST - Date.now()) : QUIET;
    const timer = setTimeout(() => {
      since.current = 0;
      void runRef.current();
    }, wait);
    return () => clearTimeout(timer);
  }, [shape, live]);

  if (!able) return null;
  return (
    <span className="aa-tidy">
      <Switch
        id="aa-tidy"
        checked={on && !priv}
        disabled={priv}
        onCheckedChange={(v) => {
          setOn(v);
          api.setOn(v);
        }}
      />
      <label htmlFor="aa-tidy">{t("Tidy Up with AI")}</label>
    </span>
  );
}
