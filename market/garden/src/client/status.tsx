/* 顶栏的一粒状态标和旁边的几样：发布的状态（未发布、有改动未发布、已发布……），补发的动作，两份（自己排版、上传网页）之间切换，
   和一行「发布后才会替换现在公开的页面」。还有一个钩子：按 CID 给一个文件的地址（编辑器里的图、视频）。 */
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useState } from "react";
import type { Env, T } from "./face.ts";
import { sameAs } from "./lib/blocks.ts";

/** An address for one of the person's files, by its CID; "" until it can be had. A hook: one in each picture. */
export function useMedia(env: Pick<Env, "useFile" | "g">, cid: string): string {
  return env.useFile(cid, env.g.types.get(cid) ?? "application/octet-stream") ?? "";
}

/* 顶栏一粒状态标：发布的状态，都没事就是已发布。data-publish 是发布的状态（测试照它等，不看显示的是哪一样） */
const LABEL = (t: T): Record<string, string> => ({
  busy: t("发布中"),
  draft: t("未发布"),
  off: t("仅自己可见"),
  theirs: t("别的设备发了新版"),
  changed: t("有改动未发布"),
  unsent: t("发布失败"),
  published: t("已发布", { $ctx: "小标记：发布的就是现在这样" }),
});
export function Chip({
  env,
  publish,
  act,
  form,
}: {
  readonly env: Env;
  readonly publish: string;
  readonly act: readonly [string, () => void] | null;
  readonly form: "garden" | "static";
}): ReactNode {
  const { g, t, face, toast } = env;
  const key = publish || "published";
  /* 「重新公开」：这一份发布过、现在对外展示的不是它（或者仅自己可见了），把它最近发布的那一版再签一版 */
  const reshow = publish !== "draft" && publish !== "busy" && g.shown.kind !== form && (form === "garden" ? !!g.pub : !!g.lastUpload);
  return (
    <span className="dr-pubtop" role="status">
      <span className="dr-chip" data-publish={key} data-sync="">
        {LABEL(t)[key]}
      </span>
      {act ? (
        <button type="button" className="dr-tbtn" onClick={act[1]}>
          {act[0]}
        </button>
      ) : null}
      {reshow ? (
        <button
          type="button"
          className="dr-tbtn"
          onClick={() => void face.showForm(form).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))}
        >
          {t("重新公开")}
        </button>
      ) : null}
    </span>
  );
}

/* 编辑器那份的发布状态：和它最近发布的那一版比。仅自己可见的（整个园地撤下了）标「仅自己可见」；
   别处发过新版时「使用该版本」（这边的改动留在撤销里），点「发布」就是用这边的盖过去 */
export function EditorStatus({ env }: { readonly env: Env }): ReactNode {
  const { g, draft: d, face, t, toast } = env;
  const pub = g.pub;
  const same = useMemo(() => (d.rev === d.pubRev || sameAs(d, pub)) && !g.cardChanged, [d, pub, g.cardChanged]);
  const unsent = pub && !g.sent.has(pub.id);
  const theirs = pub && pub.id !== d.based;
  const state = g.busy ? "busy" : g.shown.off ? "off" : !pub ? "draft" : theirs ? "theirs" : !same ? "changed" : unsent ? "unsent" : "";
  const guard = (fn: () => Promise<unknown>) => (): void =>
    void fn().catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  const act: readonly [string, () => void] | null =
    state === "unsent" ? [t("重新发布"), guard(face.send)] : state === "theirs" ? [t("使用该版本"), guard(face.takeTheirs)] : null;
  /* 这台设备上写的、城还没收到的一版，标在它自己身上 */
  return (
    <>
      <Chip env={env} publish={state} act={act} form="garden" />
      <Unsent pending={!!pub?.pending} />
    </>
  );
}

/* 两份之间切换（只换正在改的是哪一份，不发布）；对外展示的那一份标「公开中」 */
export function Forms({ env, at }: { readonly env: Env; readonly at: "garden" | "static" }): ReactNode {
  const { g, t, go } = env;
  const shown = g.shown.kind;
  const seg = (form: "garden" | "static", label: string, to: string): ReactNode => (
    <button
      type="button"
      className={`dr-tbtn dr-seg${at === form ? " on" : ""}`}
      aria-pressed={at === form}
      onClick={() => {
        if (at !== form) go(to);
      }}
    >
      {label}
      {shown === form ? <small className="dr-shown">{t("公开中")}</small> : null}
    </button>
  );
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <span className="dr-segs" role="group" aria-label={t("切换做法")} data-garden-guide="forms">
      {seg("garden", t("自己排版", { $ctx: "切换：用编辑器一块块排的那一份园地" }), "/garden/edit")}
      {seg("static", t("上传网页"), "/garden/upload")}
    </span>
  );
}

/* 换到不在对外展示的那一份时，一行小字说明发布了才换掉公开的那一页；关掉就记在这台设备上，不签名 */
export function FormHint({ env, form }: { readonly env: Env; readonly form: "garden" | "static" }): ReactNode {
  const { g, t, face } = env;
  const [seen, setSeen] = useState(!!g.pref.formHint);
  const s = g.shown;
  if (seen || !s.kind || s.kind === form) return null;
  return (
    <p className="dr-card-hint dr-form-hint" role="note">
      {t("发布后才会替换现在公开的页面")}{" "}
      <button
        type="button"
        className="link"
        onClick={() => {
          void face.setPref("formHint", true);
          setSeen(true);
        }}
      >
        {t("关闭")}
      </button>
    </p>
  );
}
