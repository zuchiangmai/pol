/* 花园的纸（V0.2 拼 HTML 的 os.sheet，这里是部件库的 Sheet，开和关是 GardenPage 的状态）：问一句行不行、发布（和发布成功）、
   分享、更多、历史版本、导出、问一个地址（链接、链接卡片、视频）、删不删子页面、上传网站、发布上传的网页，还有不是居民时去护照的那一张。
   纸上的字、按钮、类名照 V0.2 的；纸要的回答（行不行、一个地址）经 done 交回打开它的那一处。 */

import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { createElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Garden, Version } from "../model.ts";
import type { Answer, Env, GardenFace, GardenProps, SheetAsk, SvgNode, T } from "./face.ts";
import { cleanHref, pageOf, pageText, siteText } from "./lib/blocks.ts";
import { exportReading, BIG as FILE_BIG, gardenFile } from "./lib/file.ts";
import { NameRow } from "./name-row.tsx";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
const GARDEN = (t: T): string => t("花园", { $ctx: "应用名：花园，一个人的网站" });
const stamp = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const day = (ts: number): string => fmt.dateTime(ts, { year: "numeric", month: "numeric", day: "numeric", ...clockOpts() });
/** The site's address: /@<name>; with no name yet, the person's DID. */
export const addressOf = (g: Garden, plot = ""): string => `/@${g.handle || g.short}${plot ? `/${plot}` : ""}`;
/** Who may publish here, in the person's words. */
export const noHost = (env: Pick<Env, "city" | "t">): string =>
  env.city.did
    ? env.t("仅{city}居民可发布", { city: env.city.name })
    : env.t("仅此服务器所属城的居民可发布网站", { $note: "服务器的回话：这台服务器归一座城，只有住在那座城里的人能在这里发花园、网站" });

/** An SVG made elsewhere (a QR code), drawn by React from what the plugin read of it. */
export function Svg({ node }: { readonly node: SvgNode }): ReactNode {
  const props: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k === "class") props.className = v;
    else if (k.startsWith("aria-") || k.startsWith("data-") || k === "xmlns") props[k] = v;
    else props[k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
  }
  return createElement(
    node.tag,
    props,
    ...node.kids.map((kid, i) =>
      createElement(Svg, {
        key: i,
        node: kid,
      }),
    ),
  );
}

/* 复制链接的图标（分享纸、发布成功纸共用） */
function CopyIcon(): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

/** One sheet, as the page holds it open. */
interface Open {
  readonly ask: SheetAsk;
  readonly done: (answer: Answer) => void;
}

export function Sheets({ open, env }: { readonly open: Open | null; readonly env: Env }): ReactNode {
  if (!open) return null;
  const { ask, done } = open;
  switch (ask.kind) {
    case "yesNo":
      return <YesNo env={env} done={done} title={ask.title} body={ask.body} yes={ask.yes} />;
    case "publish":
      return <Publish env={env} done={done} />;
    case "share":
      return <Share env={env} done={done} />;
    case "more":
      return <More env={env} done={done} pageId={ask.pageId} form={ask.form} />;
    case "history":
      return <History env={env} done={done} />;
    case "export":
      return <Export env={env} done={done} pageId={ask.pageId} />;
    case "url":
      return <AskUrl env={env} done={done} title={ask.title} ph={ask.ph} was={ask.was} />;
    case "video":
      return <AskVideo env={env} done={done} />;
    case "drop":
      return <AskDrop env={env} done={done} title={ask.title} below={ask.below} />;
    case "folder":
      return <Folder env={env} done={done} was={ask.was} />;
    case "upload":
      return <ConfirmUpload env={env} done={done} />;
  }
}

interface Common {
  readonly env: Env;
  readonly done: (answer: Answer) => void;
}

/** The part library's sheet, closed by its own links: what V0.2's sheet held goes in it as it was. */
function Paper({
  title,
  done,
  children,
}: {
  readonly title: string;
  readonly done: (answer: Answer) => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) done(null);
      }}
      title={title}
      closeLabel={title}
      closable={false}
    >
      {children}
    </Sheet>
  );
}

/* ---------- 问一句：行不行 ---------- */
function YesNo({
  env,
  done,
  title,
  body,
  yes,
}: Common & { readonly title: string; readonly body: string; readonly yes: string }): ReactNode {
  const { t } = env;
  return (
    <Paper title={title} done={() => done(false)}>
      {body ? <p>{body}</p> : null}
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="btn primary" data-yes onClick={() => done(true)}>
          {yes}
        </button>
        <button type="button" className="link" onClick={() => done(false)}>
          {t("取消")}
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 发布：先说清楚，地址那一行（没有名字的先取一个），发布成功给链接和二维码 ---------- */
function Publish({ env, done }: Common): ReactNode {
  const { face, g, t, toast } = env;
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [after, setAfter] = useState<{ url: string; address: string; code: SvgNode | null } | null>(null);
  const before = useRef<(() => Promise<void>) | null>(null);
  const yes = async (): Promise<void> => {
    setBusy(true);
    try {
      await before.current?.();
    } catch {
      setBusy(false);
      return;
    }
    let result: Awaited<ReturnType<GardenFace["publish"]>>;
    try {
      result = await face.publish();
    } catch (err) {
      done(null);
      toast(said(err), true);
      return;
    }
    if (result.status === "partial") toast(t("上传未完成"), true);
    else if (result.status === "refused" && result.reason !== "busy") toast(noHost(env), true);
    if (result.status !== "done") {
      done(null);
      return;
    }
    const address = addressOf(face.gardenNow());
    const url = face.origin + address;
    let code: SvgNode | null = null;
    try {
      code = await face.qr(url);
    } catch {
      /* 二维码装不下就只给链接 */
    }
    setAfter({ url, address, code });
  };
  if (after)
    return (
      <Paper title={t("发布成功")} done={done}>
        <p className="dr-url mono">{after.url}</p>
        <div className="links">
          <button
            type="button"
            className="btn primary dr-icobtn"
            aria-label={t("复制链接")}
            title={t("复制链接")}
            onClick={() =>
              void face.copy(after.url).then(
                () => toast(t("已复制")),
                () => toast(t("复制失败"), true),
              )
            }
          >
            <CopyIcon />
          </button>
          <a className="link" href={after.address} target="_top" onClick={() => done(null)}>
            {t("查看网站")}
          </a>
          <button type="button" className="link" onClick={() => done(null)}>
            {t("关闭")}
          </button>
        </div>
        {after.code ? (
          <details className="dr-fold">
            <summary>{t("二维码")}</summary>
            <div className="qr">
              <Svg node={after.code} />
            </div>
          </details>
        ) : null}
      </Paper>
    );
  return (
    <Paper title={t("发布花园？")} done={done}>
      <ul className="plain dr-confirm">
        <li>{t("有链接的人都能看")}</li>
        <li>{t("已发布的版本无法收回")}</li>
      </ul>
      <div className="dr-confirm-at">
        <span className="dr-confirm-label">{t("地址", { $ctx: "发布的纸：花园发布到哪个网址" })}</span>
        <div data-outlet="garden.handle">
          <NameRow
            name={g.handle}
            me={g.me}
            host={face.host}
            resolve={face.resolve}
            takeName={face.takeName}
            t={t}
            valid={setOk}
            ready={(step) => {
              before.current = step;
            }}
          />
        </div>
      </div>
      <div className="links">
        <button type="button" className="btn" disabled={busy} onClick={() => done(null)}>
          {t("取消")}
        </button>
        <button type="button" className="btn primary" data-yes disabled={busy || !ok} onClick={() => void yes()}>
          {t("发布")}
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 分享 ---------- */
function Share({ env, done }: Common): ReactNode {
  const { face, g, t, toast } = env;
  const [code, setCode] = useState<SvgNode | null>(null);
  const [ok, setOk] = useState(true);
  const before = useRef<(() => Promise<void>) | null>(null);
  /* 打开时有没有名字：没有的提示一句（可选） */
  const [unnamed] = useState(g.handle === "");
  const url = (): string => face.origin + addressOf(face.gardenNow());
  const drawCode = useCallback(async (): Promise<void> => {
    try {
      setCode(await face.qr(face.origin + addressOf(face.gardenNow())));
    } catch {
      setCode(null);
    }
  }, [face]);
  useEffect(() => {
    void drawCode();
  }, [drawCode]);
  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      toast(said(err), true);
    }
  };
  return (
    <Paper title={t("分享", { $ctx: "标题：分享我的花园链接" })} done={done}>
      <p className="meta">{t("有链接的人都能看")}</p>
      <div className="dr-share-link">
        <div data-outlet="garden.handle">
          <NameRow
            name={g.handle}
            me={g.me}
            host={face.host}
            resolve={face.resolve}
            takeName={face.takeName}
            t={t}
            valid={setOk}
            ready={(step) => {
              before.current = step;
            }}
            changed={() => void drawCode()}
          />
        </div>
        <button
          type="button"
          className="btn primary dr-icobtn"
          aria-label={t("复制链接")}
          title={t("复制链接")}
          onClick={run(async () => {
            await before.current?.();
            try {
              await face.copy(url());
              toast(t("已复制"));
            } catch {
              toast(t("复制失败"), true);
            }
          })}
        >
          <CopyIcon />
        </button>
      </div>
      {unnamed ? (
        <p className="meta">{t("起个好记的名字（可选）", { $note: "还没有短名时，分享纸里提示可以把地址里的账号改成好记的短名" })}</p>
      ) : null}
      {code ? (
        <div className="qr" data-qr>
          <Svg node={code} />
        </div>
      ) : null}
      {face.canShare ? (
        <div className="links" style={{ marginTop: 10 }}>
          <button
            type="button"
            className="btn"
            disabled={!ok}
            onClick={run(async () => {
              try {
                await face.share(url());
              } catch (err) {
                if (!(err instanceof Error && err.name === "AbortError")) throw err;
              }
            })}
          >
            {t("分享到…", { $ctx: "按钮：用系统的分享菜单" })}
          </button>
        </div>
      ) : null}
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="link" onClick={() => done(null)}>
          {t("关闭", { $ctx: "按钮：关上这张纸" })}
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 更多：历史版本、导出、导入、清空草稿、使用帮助、其他网站；危险的一件放最后单独一排 ---------- */
function More({ env, done, pageId, form }: Common & { readonly pageId: string; readonly form: "garden" | "static" }): ReactNode {
  const { face, g, t, toast, ask } = env;
  const s = g.shown;
  const open = s.kind !== "" && !s.off;
  const hidden = s.hidden;
  const isEditor = form === "garden";
  const run = (fn: () => Promise<unknown>) => (): void => {
    void (async () => {
      try {
        await fn();
      } catch (err) {
        toast(said(err), true);
      }
    })();
  };
  return (
    <Paper title={t("更多")} done={done}>
      <div className="links">
        {open ? (
          <button
            type="button"
            className="link"
            onClick={run(async () => {
              done(null);
              await ask({ kind: "history" });
            })}
          >
            {t("历史版本")}
          </button>
        ) : null}
        {isEditor ? (
          <>
            <button
              type="button"
              className="link"
              onClick={run(async () => {
                done(null);
                await ask({ kind: "export", pageId });
              })}
            >
              {t("导出", { $ctx: "按钮：导出花园文件" })}
            </button>
            <button
              type="button"
              className="link"
              onClick={run(async () => {
                const [f] = await face.pick(".html,.json,.tar,text/html,application/json,application/x-tar", false);
                if (!f) return;
                done(null);
                await importFile(env, f);
              })}
            >
              {t("导入")}
            </button>
            <button
              type="button"
              className="link"
              onClick={run(async () => {
                done(null);
                const body = face.gardenNow().pub ? t("回到最近发布的那一版") : t("回到空白");
                if (await ask({ kind: "yesNo", title: t("清空草稿？"), body, yes: t("清空") })) {
                  await face.clearDraft();
                  toast(t("已清空"));
                }
              })}
            >
              {t("清空草稿")}
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="link"
          onClick={() => {
            done(null);
            void face.startGuide();
          }}
        >
          {t("使用帮助")}
        </button>
      </div>
      {g.hosted ? (
        <details className="dr-fold">
          <summary>{t("其他网站", { $ctx: "标题：我名下的几个地块（花园之外，上传的文件夹）" })}</summary>
          <ul className="plain dr-versions" />
          <div className="links">
            <button
              type="button"
              className="link"
              onClick={run(async () => {
                done(null);
                await ask({ kind: "folder", was: "" });
              })}
            >
              {t("上传网站", { $ctx: "按钮：把自己写的网站（一个文件夹）放到一个地块上" })}
            </button>
          </div>
        </details>
      ) : null}
      {open ? (
        <p className="dr-off">
          <button
            type="button"
            className="link danger"
            onClick={run(async () => {
              done(null);
              if (await ask({ kind: "yesNo", title: t("下架？"), body: t("下架后，别人看不到"), yes: t("下架") })) {
                if (!(await face.unpublish(""))) toast(t("发布失败"), true);
              }
            })}
          >
            {t("下架")}
          </button>
        </p>
      ) : hidden ? (
        <p className="dr-off">
          <button
            type="button"
            className="link"
            onClick={run(async () => {
              done(null);
              if (!hidden.body.off) await face.reshow(hidden.id);
            })}
          >
            {t("重新公开")}
          </button>
        </p>
      ) : null}
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="link" onClick={() => done(null)}>
          {t("关闭", { $ctx: "按钮：关上这张纸" })}
        </button>
      </div>
    </Paper>
  );
}

/* 导入：花园导出的 .html、以前的 JSON 源文件，或者 person-os 的导出。换掉现在的草稿前先问，⌘Z 能回来；不发布 */
async function importFile(env: Env, file: File): Promise<void> {
  const { face, t, toast, ask } = env;
  const got = await face.readImport(file);
  if (!(await ask({ kind: "yesNo", title: t("导入并替换草稿？"), body: t("现在的草稿会被替换，导入后不发布"), yes: t("导入") }))) return;
  await face.swapIn(got.draft);
  const counts = new Map<string, number>();
  for (const k of got.skipped) counts.set(k, (counts.get(k) ?? 0) + 1);
  const lost = [...counts].map(([what, n]) => t("{n} 个{what}", { n, what, $note: "what 是搬不过来的一种东西：视频、音频、文件" }));
  if (lost.length) toast(t("已导入，未包含{what}", { what: fmt.list(lost) }));
}

/* ---------- 历史版本 ---------- */
function History({ env, done }: Common): ReactNode {
  const { face, g, t, toast, ask, go } = env;
  const label = (v: Version): string => (v.off ? t("仅自己可见") : v.kind === "garden" ? t("原生编辑器") : v.title);
  const restore = async (id: string): Promise<void> => {
    done(null);
    if (await ask({ kind: "yesNo", title: t("恢复此版本？"), body: t("恢复后会替换现在的草稿"), yes: t("恢复") })) {
      if (await face.restoreVersion(id)) toast(t("已恢复到草稿，发布后生效"));
      go("/garden/edit");
    }
  };
  return (
    <Paper title={t("历史版本")} done={done}>
      <ul className="plain dr-versions">
        {g.versions.map((v) => (
          <li key={v.id} data-kind={v.off ? "off" : v.kind}>
            <span>
              <b>{label(v)}</b> · {day(v.at)}
              {v.off ? "" : ` · ${v.title}`}
            </span>
            {v.off ? null : (
              <>
                <a className="link" href={`${addressOf(g)}?v=${v.id}`} target="_blank" rel="noopener">
                  {t("查看", { $ctx: "链接：看历史里的这一版" })}
                </a>
                <button type="button" className="link" onClick={() => void restore(v.id)}>
                  {t("恢复此版本")}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="link" onClick={() => done(null)}>
          {t("关闭", { $ctx: "按钮：关上这张纸" })}
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 导出：草稿、已发布版（双击就能离线打开的 .html），一页的字、全部的字、阅读副本 ---------- */
function Export({ env, done, pageId }: Common & { readonly pageId: string }): ReactNode {
  const { face, g, t, toast, ask } = env;
  const last = g.pub;
  const untitled = (): string => t("未命名");
  const run = (fn: () => Promise<void>) => (): void => {
    void fn().catch((err: unknown) => toast(said(err), true));
  };
  const exportGarden = async (which: "draft" | "published"): Promise<void> => {
    const draft = face.draftNow();
    const v = which === "published" ? face.gardenNow().pub : null;
    const d = v ? { ...draft, root: v.root, pages: v.pages, style: v.style, based: v.id } : draft;
    const html = await gardenFile(d, { proofs: v ? v.proofs : face.gardenNow().proofs, t });
    if (
      html.length > FILE_BIG &&
      !(await ask({
        kind: "yesNo",
        title: t("文件较大"),
        body: t("文件约 {mb} MB，仍要导出？", { mb: Math.round(html.length / 1048576) }),
        yes: t("导出", { $ctx: "按钮：导出花园文件" }),
      }))
    )
      return;
    const name = d.profile.name || GARDEN(t);
    face.download(
      `${
        v
          ? t("花园-{name}-已发布-{date}", { name, date: stamp(), $note: "导出的文件名，后面接 .html" })
          : t("花园-{name}-{date}", { name, date: stamp(), $note: "导出的文件名，后面接 .html" })
      }.html`,
      html,
      "text/html",
    );
  };
  return (
    <Paper title={t("导出", { $ctx: "标题：导出花园文件" })} done={done}>
      <div className="links">
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            done(null);
            run(() => exportGarden("draft"))();
          }}
        >
          {t("导出草稿")}
        </button>
        {last ? (
          <button
            type="button"
            className="btn"
            onClick={() => {
              done(null);
              run(() => exportGarden("published"))();
            }}
          >
            {t("导出已发布版")}
          </button>
        ) : null}
        <button type="button" className="link" onClick={() => done(null)}>
          {t("取消")}
        </button>
      </div>
      <div className="links" style={{ marginTop: 10 }}>
        <button
          type="button"
          className="link"
          onClick={run(async () => {
            const d = face.draftNow();
            try {
              await face.copy(pageText(d, pageOf(d, pageId) ? pageId : d.root, untitled()));
              toast(t("已复制"));
            } catch {
              toast(t("复制失败"), true);
            }
          })}
        >
          {t("复制这一页文字", { $ctx: "按钮：把正在看的这一页的字复制下来（不带图片）" })}
        </button>
        <button
          type="button"
          className="link"
          onClick={run(async () => {
            const d = face.draftNow();
            face.download(
              `${t("{title}-文字-{date}", { title: d.pages[d.root]?.title || d.profile.name || GARDEN(t), date: stamp(), $note: "导出的文件名，后面接 .txt" })}.txt`,
              siteText(d, untitled()),
              "text/plain",
            );
          })}
        >
          {t("导出全部文字", { $ctx: "按钮：把整个花园的字导出成一个 .txt 文件" })}
        </button>
        {last ? (
          <button
            type="button"
            className="link"
            onClick={run(async () => {
              const pub = face.gardenNow().mine;
              if (!pub || pub.off) throw new Error(t("尚未发布"));
              // The pictures go into the file as they are: data: addresses, read from this device.
              const shown = new Map<string, string>();
              for (const f of Object.values(pub.files)) shown.set(f.hash, await face.dataUrl(f.hash, f.mime).catch(() => ""));
              const html = await exportReading(pub, { t, me: face.gardenNow().me, img: (cid) => shown.get(cid) ?? "" });
              face.download(`${pub.pages[pub.root]?.title || pub.name || GARDEN(t)}-${stamp()}.html`, html, "text/html");
            })}
          >
            {t("阅读副本")}
          </button>
        ) : null}
      </div>
    </Paper>
  );
}

/* ---------- 问一个地址：链接、链接卡片 ---------- */
function AskUrl({ env, done, title, ph, was }: Common & { readonly title: string; readonly ph: string; readonly was: string }): ReactNode {
  const { t } = env;
  const [value, setValue] = useState(was);
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const yes = (): void => {
    const raw = value.trim();
    if (!raw && was) {
      done("");
      return;
    }
    const v = cleanHref(/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? `https://${raw}` : raw);
    if (!v) {
      setErr(t("无法识别此地址"));
      return;
    }
    done(v);
  };
  return (
    <Paper title={title} done={done}>
      <input
        ref={input}
        className="field"
        id="drUrl"
        placeholder={ph}
        inputMode="url"
        autoComplete="off"
        aria-label={ph}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") yes();
        }}
      />
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="btn primary" data-yes onClick={yes}>
          {t("确定", { $ctx: "按钮：用这个地址" })}
        </button>
        <button type="button" className="link" onClick={() => done(null)}>
          {t("取消")}
        </button>
      </div>
      <p className="say bad" data-err>
        {err}
      </p>
    </Paper>
  );
}

/* ---------- 问一个视频：网址，或者这台设备上的一个视频文件 ---------- */
function AskVideo({ env, done }: Common): ReactNode {
  const { t, face } = env;
  const [value, setValue] = useState("");
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const yes = (): void => {
    const raw = value.trim();
    const v = cleanHref(/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? `https://${raw}` : raw);
    if (!v || !/^https?:/i.test(v)) {
      setErr(t("无法识别此地址"));
      return;
    }
    done(v);
  };
  return (
    <Paper title={t("视频")} done={done}>
      <input
        ref={input}
        className="field"
        id="drUrl"
        placeholder={t("视频地址")}
        inputMode="url"
        autoComplete="off"
        aria-label={t("视频地址")}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") yes();
        }}
      />
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="btn primary" data-yes onClick={yes}>
          {t("确定", { $ctx: "按钮：用这个地址" })}
        </button>
        <button
          type="button"
          className="link"
          onClick={() =>
            void face.pick("video/mp4,video/webm", false).then(([f]) => {
              if (f) done({ file: f });
            })
          }
        >
          {t("上传视频文件", { $ctx: "按钮：不用网址，从这台设备挑一个视频文件放进花园" })}
        </button>
        <button type="button" className="link" onClick={() => done(null)}>
          {t("取消")}
        </button>
      </div>
      <p className="say bad" data-err>
        {err}
      </p>
    </Paper>
  );
}

/* ---------- 删不删一个有内容的子页面 ---------- */
function AskDrop({ env, done, title, below }: Common & { readonly title: string; readonly below: number }): ReactNode {
  const { t } = env;
  return (
    <Paper title={t("删除「{title}」？", { title: title || t("未命名") })} done={() => done(false)}>
      {below ? <p className="meta">{t("包括其下的 {n} 个子页面", { n: below })}</p> : null}
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="btn danger" data-yes onClick={() => done(true)}>
          {t("删除", { $ctx: "按钮：删掉页面" })}
        </button>
        <button type="button" className="link" onClick={() => done(false)}>
          {t("保留", { $ctx: "按钮：不删页面" })}
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 上传网站：一个文件夹放到名下的一个地块上 ---------- */
function Folder({ env, done, was }: Common & { readonly was: string }): ReactNode {
  const { t, face, g, toast } = env;
  const [plot, setPlot] = useState(was);
  const [err, setErr] = useState("");
  const pick = async (): Promise<void> => {
    const name = plot.trim().toLowerCase();
    if (!name || !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name)) {
      setErr(t("网站名只限小写字母、数字和连字符"));
      return;
    }
    const list = await face.pickFolder();
    if (!list.length) return;
    done(null);
    try {
      await face.uploadSite(await face.siteFiles(list), name);
    } catch (e) {
      toast(said(e), true);
    }
  };
  return (
    <Paper title={t("上传网站", { $ctx: "按钮：把自己写的网站（一个文件夹）放到一个地块上" })} done={done}>
      <label className="dr-handle">
        <span>{`${face.host}${addressOf(g)}/`}</span>
        <input
          className="field"
          id="drPlot"
          value={plot}
          maxLength={32}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label={t("网站名", { $ctx: "输入框：地块的名字，放在网址里" })}
          readOnly={!!was}
          // biome-ignore lint/a11y/noAutofocus: the sheet is opened to type this one name
          autoFocus={!was}
          onChange={(e) => setPlot(e.target.value)}
        />
      </label>
      <p className="meta">{t("有链接的人都能看")}</p>
      <div className="links" style={{ marginTop: 14 }}>
        <button type="button" className="btn primary" onClick={() => void pick()}>
          {t("选择文件夹")}
        </button>
        <button type="button" className="link" onClick={() => done(null)}>
          {t("取消")}
        </button>
      </div>
      <p className="say bad" data-err>
        {err}
      </p>
    </Paper>
  );
}

/* ---------- 发布上传的网页：地址那一行，先取名字 ---------- */
function ConfirmUpload({ env, done }: Common): ReactNode {
  const { t, face, g } = env;
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const before = useRef<(() => Promise<void>) | null>(null);
  return (
    <Paper title={t("发布花园？")} done={() => done(false)}>
      <p>{t("有链接的人都能看")}</p>
      <p className="dr-url mono">{addressOf(g)}</p>
      <div data-outlet="garden.handle">
        <NameRow
          name={g.handle}
          me={g.me}
          host={face.host}
          resolve={face.resolve}
          takeName={face.takeName}
          t={t}
          valid={setOk}
          ready={(step) => {
            before.current = step;
          }}
        />
      </div>
      <div className="links">
        <button type="button" className="btn" onClick={() => done(false)}>
          {t("取消")}
        </button>
        <button
          type="button"
          className="btn primary"
          data-yes
          disabled={busy || !ok}
          onClick={() => {
            setBusy(true);
            void (async () => {
              try {
                await before.current?.();
                done(true);
              } catch {
                setBusy(false);
              }
            })();
          }}
        >
          {t("发布")}
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 还不是这座城的居民：一句话、一个按钮，去护照入住。自己关掉纸就回桌面 ---------- */
export function Gate({ city, t, go }: { readonly city: Env["city"]; readonly t: T; readonly go: GardenProps["go"] }): ReactNode {
  return (
    <>
      <div className="page" />
      <Sheet
        open
        onOpenChange={(on) => {
          if (!on) go("/");
        }}
        title=""
        closeLabel={t("关闭")}
        closable={false}
      >
        <div data-gate>
          {city.did ? (
            <>
              <p className="big">
                {t("先成为{city}的居民，才能创建花园", {
                  city: city.name,
                  $note: "city 是此服务器所属城的名字。还不是居民时，打开花园给出这一页和一张纸，去护照入住",
                })}
              </p>
              <p>
                <button type="button" className="btn primary" data-go onClick={() => go(`/passport/apply/${city.did}?next=garden`)}>
                  {t("前往护照")}
                </button>
              </p>
            </>
          ) : (
            <>
              <p className="big">
                {t("此服务器尚未指定所属的城，暂时无法创建花园", { $note: "服务器的运营者没写 home.txt：没有城可以申请入住" })}
              </p>
              <p>{t("请联系服务器的运营者")}</p>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}
