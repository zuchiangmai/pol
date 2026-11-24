/* 添加素材那张纸底边的「AI 整理」（#491）：默认开，这台设备记着（pref.tidy）。
   开着的时候，托盘里的链接、文件等卡片都取回来、再停手 1.5 秒，一次交给去处那座城的 DeepSeek 看一遍（界面插件的 tidy → lib/tidy.ts 的 askTidy）；
   卡片迟迟不回的，最多等 12 秒先把取到了的交出去。一长串网址这样只交一次，名额省着用。
   回来的结果并进托盘（lib/tidy.ts 的 applyTidy）：译的一句、通用标题挑出来要人填、文件照第一页起名。不判内容相同（#497）。
   没有开关的情形：城没开设计助手、我不是那里的居民、城的 DeepSeek 余额已用完或密钥无效、托盘里没有链接和文件。
   按了「不公开」：这一批不交，已经并进来的收起来（clearTidy）；关掉开关也一样。不写「…将发送至 DeepSeek」那一行（负责人 2026-11-14） */
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Tray } from "./add.tsx";
import type { T } from "./face.ts";
import type { IntakeItem } from "./lib/intake.ts";
import { applyTidy, clearTidy, type TidyResult, tidyBusy, tidyTodo } from "./lib/tidy.ts";

export type TidyApi = {
  /* 这台设备记着的开关 */
  readonly on: boolean;
  readonly setOn: (on: boolean) => void;
  /* 这个去处能不能整理：城开着设计助手，我住在那里 */
  readonly able: (chanId: string) => boolean;
  readonly run: (chanId: string, items: IntakeItem[], texts: ReadonlyMap<string, string>, ok: () => boolean) => Promise<TidyResult | null>;
  readonly firstPage: (file: File) => Promise<string>;
};

/* 停手多久才交：链接一条条粘、文件一张张选的时候不交半批 */
const QUIET = 1500;
/* 卡片还在取的时候最多等多久 */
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
  /* 交过的（成没成都算，免得反复花钱）；文件第一页的字读一次 */
  const done = useRef(new Set<string>());
  /* 有东西等着交是从什么时候起的（卡片迟迟不回时按它算最多等多久） */
  const since = useRef(0);
  const texts = useRef(new Map<string, string>());
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  /* 关掉、按了不公开、用不了：整理的几样收起来，再打开时重新整理 */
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
    /* 读第一页、问城开没开的这几秒里，人可能按了「不公开」、关了开关、关了纸：交出去前（tidy.ts 里每一批前）再问一次 */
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

  /* 托盘变了（放进来、卡片取到）：还有没交的，等卡片都回来再停手 1.5 秒交；卡片迟迟不回，从有东西等着起最多 12 秒 */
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
      <label htmlFor="aa-tidy">{t("AI 整理")}</label>
    </span>
  );
}
