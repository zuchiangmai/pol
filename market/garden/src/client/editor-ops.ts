// Draft mutation operations and link dialog for the garden editor.
import type { MutableRefObject } from "react";
import type { Block, Run } from "../model.ts";
import { type MenuAt, nameOf, P, type Picked, SLASH_HEAD, TITLE, TURN, type Want } from "./editor-meta.tsx";
import type { Env } from "./face.ts";
import * as D from "./lib/blocks.ts";

export type Ops = ReturnType<typeof makeOps>;

/* 对草稿的一样样改动：变换本身在 lib/blocks.ts，这里接上草稿（change）和光标（want、place）。
   都在事件发生时从 draftNow() 拿最新的，不靠画的时候留下的旧值 */
export function makeOps(
  env: Env,
  pageId: string,
  want: MutableRefObject<Want | null>,
  place: (id: string, at?: number | "end", end?: number | "end") => boolean,
) {
  const { face, t, go } = env;
  const blocks = (): readonly Block[] => face.draftNow().pages[pageId]?.blocks || [];
  const at = (id: string): number => blocks().findIndex((b) => b.id === id);
  const edit = (fn: (bs: readonly Block[]) => readonly Block[], key?: string): void =>
    void face.change((d) => D.withBlocks(d, pageId, fn), key);
  const focus = (id: string, pos: number | "end" = 0, end?: number | "end"): void => {
    want.current = { id, at: pos, ...(end === undefined ? {} : { end }) };
  };
  /* 一个变换：{ blocks, focus } 换进草稿，画完把光标放到 focus；草稿没变（不会重画）就当场放 */
  const apply = (fn: (bs: readonly Block[]) => D.Step): void => {
    const before = face.draftNow();
    let f: Want | null = null;
    edit((bs) => {
      const r = fn(bs);
      f = r.focus ? ("title" in r.focus ? { id: TITLE, at: 0 } : r.focus) : null;
      return r.blocks;
    });
    const w = f as Want | null;
    if (w && "id" in w) {
      if (face.draftNow() === before) place(w.id, w.at);
      else want.current = w;
    }
  };
  /* 这几块里有下面还有东西的页面，删之前问一句 */
  const confirmPages = async (ids: readonly string[]): Promise<boolean> => {
    const d = face.draftNow();
    const links = blocks().filter((b) => ids.includes(b.id) && b.type === "pageLink");
    for (const b of links) {
      const sub = D.pageOf(d, P(b).pageId);
      const below = D.descendants(d, P(b).pageId).size;
      const full = sub && (below || sub.blocks.some((x) => !D.isText(x) || D.lengthOf(x.content)));
      if (full && !(await env.ask({ kind: "drop", title: sub.title, below }))) return false;
    }
    return true;
  };
  const ops = {
    /* 光标挪过去，不改草稿（也就不进撤销） */
    select: (id: string, s: number, e?: number): boolean => place(id, s, e),
    /* 打字：DOM 已经是这个样子了，只存下来 */
    typed: (id: string, content: readonly Run[]): void => edit((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b)), `t:${id}`),
    /* 从外面换内容：整块重写，光标放到 pos（或者选中 pos..end） */
    setText(id: string, content: readonly Run[], pos: number | "end", end?: number): void {
      edit((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b)));
      focus(id, pos, end);
    },
    set: (id: string, patch: Partial<Block>, key?: string): void =>
      edit((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)), key),
    turn(id: string, k: string, content?: readonly Run[], pos = 0): void {
      edit((bs) => D.turn(bs, id, k, content));
      focus(id, pos);
    },
    indent: (id: string, delta: number): void => edit((bs) => D.indentBy(bs, id, delta)),
    indentRange: (ids: readonly string[], delta: number): void => edit((bs) => ids.reduce((list, id) => D.indentBy(list, id, delta), bs)),
    split: (id: string, runs: readonly Run[], s: number, e: number): void => apply((bs) => D.split(bs, id, runs, s, e)),
    back: (id: string, runs: readonly Run[]): void => apply((bs) => D.back(bs, id, runs)),
    forward: (id: string, runs: readonly Run[]): void => apply((bs) => D.forward(bs, id, runs)),
    paste: (id: string, runs: readonly Run[], s: number, e: number, lines: readonly (string | Block)[]): void =>
      apply((bs) => D.paste(bs, id, runs, s, e, lines)),
    /* 空的一行贴了一个网址：换成链接卡片，再去取标题、摘要 */
    bookmark(id: string, url: string, replace = true): void {
      const nb = D.block("bookmark", { props: { url, title: "" } });
      apply((bs) => D.place(bs, id, [nb], replace));
      void face.fillCard(nb.id, url).catch(() => undefined);
    },
    /* 从别的网页拖进来的图：取回来放在 after 后面，取不到就放一张链接卡片 */
    async imageUrl(after: string, url: string): Promise<void> {
      try {
        const img = await face.imageFrom(url);
        apply((bs) => D.place(bs, after, [D.block("image", { props: { src: img.src, w: img.w, h: img.h, caption: "" } })], false));
      } catch {
        ops.bookmark(after, url, false);
      }
    },
    step(id: string, up: boolean): boolean {
      const next = blocks()[at(id) + (up ? -1 : 1)];
      if (next) place(next.id, up ? "end" : 0);
      return !!next;
    },
    insert(after: string, add: readonly Block[], focusId: string | undefined = add[0]?.id, pos = 0): void {
      edit((bs) => D.insertAfter(bs, after, add));
      if (focusId) focus(focusId, pos);
    },
    remove: (id: string): Promise<void> => ops.removeRange([id]),
    /* 整页所有块（第二次 ⌘A） */
    ends(): Picked | null {
      const bs = blocks();
      const first = bs[0];
      const last = bs[bs.length - 1];
      return first && last ? { a: first.id, b: last.id } : null;
    },
    async removeRange(ids: readonly string[]): Promise<void> {
      if (!ids.length || !(await confirmPages(ids))) return;
      const bs = blocks();
      const i = at(ids[0] as string);
      const j = at(ids[ids.length - 1] as string);
      const near = bs[i - 1] || bs[j + 1];
      edit((list) => list.filter((x) => !ids.includes(x.id)));
      if (near) focus(near.id, D.isText(near) ? "end" : 0);
    },
    /* 转换为页面：开着那一页，光标放到新页面的标题末尾 */
    toPage(id: string): void {
      const [x, nid] = D.blockToPage(face.draftNow(), pageId, id);
      if (!nid) return;
      void face.change(() => x);
      want.current = { title: nid };
      go(`/garden/p/${nid}`);
    },
    /* 移动到别的页面（连同下面缩进的几块），提示挪到了哪 */
    moveToPage(id: string, to: string): void {
      const before = face.draftNow();
      const x = D.moveBlock(before, pageId, id, to);
      if (x === before) return;
      void face.change(() => x);
      env.toast(t("已移到「{title}」", { title: nameOf(x, to, t) }));
    },
    /* 选中的几块复制一份接在后面，选中换成复制出来的那几块 */
    duplicateRange(ids: readonly string[]): Picked | null {
      const bs = blocks();
      const copies = ids
        .map((id) => bs[at(id)])
        .filter((b): b is Block => !!b && b.type !== "pageLink")
        .map((b) => ({ ...structuredClone(b), id: D.newId(6) }));
      const first = copies[0];
      const last = copies[copies.length - 1];
      if (!first || !last) return null;
      edit((list) => D.insertAfter(list, ids[ids.length - 1], copies));
      return { a: first.id, b: last.id };
    },
    duplicate(id: string): void {
      const b = blocks()[at(id)];
      if (!b || b.type === "pageLink") return;
      const copy = { ...structuredClone(b), id: D.newId(6) };
      ops.insert(id, [copy], copy.id);
    },
    move(id: string, delta: number): void {
      edit((bs) => D.moveBy(bs, id, delta));
      const b = blocks()[at(id)];
      focus(id, b && D.isText(b) ? "end" : 0);
    },
    moveRange: (ids: readonly string[], delta: number): void => edit((bs) => D.moveRange(bs, ids, delta)),
    moveTo: (id: string, target: string, before: boolean): void => edit((bs) => D.moveTo(bs, id, target, before)),
    /* 表格：改一格、加减行列、首行做表头 */
    table: (id: string, fn: (props: Record<string, any>) => Record<string, unknown>, key?: string): void =>
      edit((bs) => bs.map((b) => (b.id === id ? { ...b, props: { ...b.props, ...fn(P(b)) } } : b)), key),
    /* 斜杠菜单选了一样：先把 /… 这几个字拿掉，再变成那一种，或者在这里放一块别的 */
    async pick(id: string, k: string): Promise<void> {
      const b = blocks()[at(id)];
      if (!b) return;
      const head = (SLASH_HEAD.exec(D.plain(b.content)) || [""])[0].length;
      const rest = D.dropHead(b.content, head);
      if (TURN.includes(k)) {
        ops.turn(id, k, rest);
        return;
      }
      const empty = !D.lengthOf(rest);
      const strip = (bs: readonly Block[]): readonly Block[] => bs.map((x) => (x.id === id ? { ...x, content: rest } : x));
      const put = (nb: Block): void => apply((bs) => D.place(strip(bs), id, [nb], empty));
      if (k === "divider") return put(D.block("divider"));
      if (k === "table")
        return put(
          D.block("table", {
            props: {
              rows: [
                ["", "", ""],
                ["", "", ""],
              ],
              head: false,
            },
          }),
        );
      if (D.PROOF.includes(k)) return put(D.block(k));
      if (k === "page") {
        const [d, nid] = D.addPage(D.withBlocks(face.draftNow(), pageId, strip), pageId, id);
        void face.change(() => (empty ? D.withBlocks(d, pageId, (bs) => bs.filter((x) => x.id !== id)) : d));
        want.current = { title: nid };
        go(`/garden/p/${nid}`);
        return;
      }
      /* 视频、链接卡片、图片要先等一张纸或者选图：这之前先把 /… 拿掉 */
      edit(strip);
      focus(id, 0);
      if (k === "video" || k === "bookmark") {
        const got =
          k === "video"
            ? await env.ask({ kind: "video" })
            : (await env.ask({ kind: "url", title: t("链接卡片"), ph: t("网址"), was: "" })) || null;
        /* 传了一个视频文件：原样留在这台设备上（按内容的指纹），发布时传上去 */
        if (got && typeof got === "object") {
          try {
            const media = await face.keepFile(got.file);
            apply((bs) => D.place(bs, id, [D.block("video", { props: { media } })], empty));
          } catch (e) {
            env.toast(e instanceof Error ? e.message : String(e), true);
            place(id, 0);
          }
          return;
        }
        if (typeof got === "string" && got && k === "bookmark") ops.bookmark(id, got, empty);
        else if (typeof got === "string" && got) apply((bs) => D.place(bs, id, [D.block(k, { props: { url: got } })], empty));
        else place(id, 0);
        return;
      }
      if (k === "image") {
        const files = await face.pick("image/*", true);
        if (files.length) await ops.images(id, files, empty);
      }
    },
    /* 放几张图：在 after 后面（replace 就换掉 after 那一块空的） */
    async images(after: string, files: readonly File[], replace = false): Promise<void> {
      try {
        const got: Block[] = [];
        /* 页面上画压过的那张；原图（比它大的）原样留着，发布时一起传，访客点开看原图 */
        for (const f of files.slice(0, 12)) {
          const img = await face.shrink(f);
          const orig = await face.keepOriginal(f, img);
          got.push(D.block("image", { props: { src: img.src, w: img.w, h: img.h, caption: "", ...(orig ? { orig } : {}) } }));
        }
        if (got.length) apply((bs) => D.place(bs, after, got, replace));
      } catch (e) {
        env.toast(e instanceof Error ? e.message : String(e), true);
      }
    },
    /* 标题上回车：到第一块（第一块不是字就在最上面垫一块正文） */
    top(): void {
      const first = blocks()[0];
      if (first && D.isText(first)) {
        if (!place(first.id, 0)) focus(first.id, 0);
        return;
      }
      const nb = D.para();
      edit((bs) => [nb, ...bs]);
      focus(nb.id, 0);
    },
    /* 点页面下面的空白：最后一块是空的正文就到那里，不是就加一块 */
    tail(): void {
      const bs = blocks();
      const last = bs[bs.length - 1];
      if (last && last.type === "paragraph" && !D.lengthOf(last.content) && !D.indentOf(last)) {
        place(last.id, 0);
        return;
      }
      const nb = D.para();
      edit((list) => [...list, nb]);
      focus(nb.id, 0);
    },
    /* 手机键盘上的「+」：这一块是空的正文就在这里打开斜杠菜单，不是就在下面加一块再打开 */
    slash(id: string, setMenu: (m: MenuAt | null) => void): void {
      const b = blocks()[at(id)];
      if (!b) return;
      if (b.type === "paragraph" && !D.lengthOf(b.content)) {
        ops.setText(id, [{ text: "/" }], 1);
        setMenu({ id, q: "", sel: 0 });
        return;
      }
      const nb = { ...D.para("/"), ...(D.indentOf(b) ? { indent: D.indentOf(b) } : {}) };
      ops.insert(id, [nb], nb.id, 1);
      setMenu({ id: nb.id, q: "", sel: 0 });
    },
  };
  return ops;
}

/* 给选中的字加链接。取消了只把选区放回去，草稿不动（也就不进撤销） */
export async function link(env: Env, ops: Ops, id: string, runs: readonly Run[], s: number, end: number): Promise<void> {
  const was = D.splitRuns(D.splitRuns(runs, s)[1], end - s)[0].find((r) => r.href)?.href || "";
  const url = await env.ask({ kind: "url", title: env.t("链接"), ph: "https://", was });
  if (url === null || typeof url !== "string") {
    ops.select(id, s, end);
    return;
  }
  ops.setText(id, D.styleRange(runs, s, end, "href", url), end);
}
