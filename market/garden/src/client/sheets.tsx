/* 花园的纸与确认框：
   - 名片发布 / 分享纸（CardSheet）：标准 @pol/ui-kit/sheet，含 @名字 设置/展示、白底二维码、公开地址复制/打开、空间额度条与发布按钮。
   - 历史版本纸（History）：支持查看（/@handle?v=<cid>）与恢复/重新展示（涵盖编辑器版与独立上传版）。
   - 破坏性确认（yesNo / drop）：使用标准 @pol/ui-kit/alert-dialog。
   - 轻量导出、链接地址、视频插入纸。 */

import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Sheet } from "@pol/ui-kit/sheet";
import { Check, Copy, ExternalLink, Share2 } from "lucide-react";
import { createElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { Garden, Version } from "../model.ts";
import type { Answer, Env, GardenFace, SheetAsk, SvgNode, T } from "./face.ts";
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

const MB = 1_048_576;
export function formatSpace(used: number, quota: number): string {
  const u = used < MB ? `${Math.max(0.1, used / MB).toFixed(1)} MB` : `${(used / MB).toFixed(1)} MB`;
  const q = `${Math.round(quota / MB)} MB`;
  return `${used === 0 ? "0 MB" : u} / ${q}`;
}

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

interface Open {
  readonly ask: SheetAsk;
  readonly done: (answer: Answer) => void;
}

export function Sheets({ open, env }: { readonly open: Open | null; readonly env: Env }): ReactNode {
  if (!open) return null;
  const { ask, done } = open;
  switch (ask.kind) {
    case "yesNo":
      return (
        <AlertDialog
          open
          onOpenChange={(on) => {
            if (!on) done(false);
          }}
          title={ask.title}
          {...(ask.body ? { description: ask.body } : {})}
          cancelLabel={env.t("取消")}
          actionLabel={ask.yes}
          {...(ask.danger ? { danger: true } : {})}
          onAction={() => done(true)}
        />
      );
    case "drop":
      return (
        <AlertDialog
          open
          onOpenChange={(on) => {
            if (!on) done(false);
          }}
          title={env.t("删除「{title}」？", { title: ask.title || env.t("未命名", { $ctx: "标题没写时" }) })}
          description={
            ask.below > 0 ? env.t("包含的 {n} 个子页面会一起删除（可撤销）", { n: ask.below }) : env.t("页面内的内容会一起删除（可撤销）")
          }
          cancelLabel={env.t("取消")}
          actionLabel={env.t("删除")}
          danger
          onAction={() => done(true)}
        />
      );
    case "card":
      return <CardSheet env={env} mode={ask.mode ?? "publish"} done={done} />;
    case "history":
      return <History env={env} done={done} />;
    case "export":
      return <Export env={env} done={done} pageId={ask.pageId} />;
    case "url":
      return <AskUrl env={env} done={done} title={ask.title} ph={ask.ph} was={ask.was} />;
    case "video":
      return <AskVideo env={env} done={done} />;
  }
}

interface Common {
  readonly env: Env;
  readonly done: (answer: Answer) => void;
}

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
      closable
    >
      {children}
    </Sheet>
  );
}

/* ---------- 唯一发布与分享名片纸：@名字、白底二维码、空间配额、一键发布 ---------- */
function CardSheet({ env, mode, done }: Common & { readonly mode: "publish" | "share" | "static" }): ReactNode {
  const { face, g, draft: d, t, toast, ask } = env;
  const [busy, setBusy] = useState(false);
  const [nameOk, setNameOk] = useState(!!g.handle);
  const [justPublished, setJustPublished] = useState(false);
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState<SvgNode | null>(null);
  const before = useRef<(() => Promise<void>) | null>(null);

  const live = !!g.shown.kind && !g.shown.off;
  const dirty = g.shown.kind !== "garden" || g.shown.off || d.rev !== (d.pubRev ?? 0) || g.cardChanged;
  const isStaticConfirm = mode === "static";
  const showPublishBtn = isStaticConfirm || (mode !== "share" && (!live || dirty) && !justPublished);
  const address = addressOf(g);
  const fullUrl = g.handle ? `${face.origin}${address}` : "";

  useEffect(() => {
    let alive = true;
    if (!fullUrl) {
      setCode(null);
      return undefined;
    }
    void face.qr(fullUrl).then((svg) => {
      if (alive) setCode(svg);
    });
    return () => {
      alive = false;
    };
  }, [face, fullUrl]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const doPublish = async (): Promise<void> => {
    setBusy(true);
    try {
      await before.current?.();
    } catch {
      setBusy(false);
      return;
    }
    if (isStaticConfirm) {
      setBusy(false);
      done(true);
      return;
    }
    let result: Awaited<ReturnType<GardenFace["publish"]>>;
    try {
      result = await face.publish();
    } catch (err) {
      setBusy(false);
      toast(said(err), true);
      return;
    }
    if (result.status === "partial") toast(t("上传未完成"), true);
    setBusy(false);
    setJustPublished(true);
  };

  const doCopy = async (): Promise<void> => {
    if (!fullUrl) return;
    try {
      await face.copy(fullUrl);
      setCopied(true);
    } catch {
      toast(t("复制失败"), true);
    }
  };

  const doUnpublish = async (): Promise<void> => {
    const ok = await ask({
      kind: "yesNo",
      title: t("撤下花园？"),
      body: t("撤下后将从展厅隐去，他人无法访问；草稿和历史版本仍会保留。"),
      yes: t("撤下"),
      danger: true,
    });
    if (!ok) return;
    try {
      await face.unpublish();
      toast(t("已撤下"));
      done(null);
    } catch (err) {
      toast(said(err), true);
    }
  };

  const sheetTitle = justPublished ? t("已发布") : isStaticConfirm ? t("发布独立网页") : showPublishBtn ? t("发布花园") : t("我的花园名片");

  const space = g.space;
  const pct = space && space.quota > 0 ? Math.min(100, Math.round((space.used / space.quota) * 100)) : 0;

  return (
    <Paper title={sheetTitle} done={done}>
      <div className="dr-card-sheet">
        <NameRow
          name={g.handle}
          me={g.me}
          host={face.host}
          resolve={face.resolve}
          takeName={face.takeName}
          t={t}
          valid={setNameOk}
          ready={(fn) => {
            before.current = fn;
          }}
        />

        {fullUrl ? (
          <div className="dr-qr-card">
            {code ? (
              <div className="dr-qr-well" role="img" aria-label={fullUrl}>
                <Svg node={code} />
              </div>
            ) : null}
            <div className="dr-url-row">
              <span className="dr-url-text" title={fullUrl}>
                {face.host}
                {address}
              </span>
              <button type="button" className="dr-icon-btn" aria-label={copied ? t("已复制") : t("复制链接")} onClick={() => void doCopy()}>
                {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              </button>
              <a className="dr-icon-btn" href={address} target="_blank" rel="noopener" aria-label={t("打开页面")}>
                <ExternalLink size={15} aria-hidden="true" />
              </a>
              {face.canShare ? (
                <button
                  type="button"
                  className="dr-icon-btn"
                  aria-label={t("分享")}
                  onClick={() => void face.share(fullUrl).catch(() => {})}
                >
                  <Share2 size={15} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {space ? (
          <div className="dr-quota">
            <div className="dr-quota-head">
              <span>{t("存储空间")}</span>
              <span className="dr-quota-mono">{formatSpace(space.used, space.quota)}</span>
            </div>
            <div className="dr-quota-track" aria-hidden="true">
              <div className="dr-quota-fill" style={{ width: `${pct}%` }} />
            </div>
            {!space.resident ? <p className="dr-quota-note">{t("访客额度 10 MB，入住城邦后自动扩展至 200 MB")}</p> : null}
          </div>
        ) : null}

        {showPublishBtn ? (
          <p className="dr-card-note">
            {isStaticConfirm && live && g.shown.kind === "garden"
              ? t("发布后公开页面将切换为独立网页，原有写作版保留在历史版本中。")
              : !isStaticConfirm && live && g.shown.kind === "static"
                ? t("发布后公开页面将切换为写作版，原有独立网页保留在历史版本中。")
                : t("发布后会挂入花园展厅，任何拿到链接的人都可直接访问。")}
          </p>
        ) : null}

        <div className="dr-card-actions">
          {showPublishBtn ? (
            <button type="button" className="dr-pub-btn" disabled={busy || (!g.handle && !nameOk)} onClick={() => void doPublish()}>
              {busy ? t("发布中…") : live ? t("发布更新") : t("立即发布")}
            </button>
          ) : (
            <button type="button" className="dr-pub-btn" onClick={() => done(null)}>
              {t("完成")}
            </button>
          )}
          {live && !isStaticConfirm ? (
            <button type="button" className="dr-danger-link" onClick={() => void doUnpublish()}>
              {t("撤下花园")}
            </button>
          ) : null}
        </div>
      </div>
    </Paper>
  );
}

/* ---------- 历史版本 ---------- */
function History({ env, done }: Common): ReactNode {
  const { face, g, t, toast, ask } = env;
  const restore = async (v: Version): Promise<void> => {
    if (v.kind === "static") {
      const ok = await ask({
        kind: "yesNo",
        title: t("重新展示此版本？"),
        body: t("将把这一版独立网页设为当前公开展示的版本"),
        yes: t("展示"),
      });
      if (!ok) return;
      try {
        await face.reshow(v.id);
        toast(t("已恢复展示"));
        done(null);
      } catch (err) {
        toast(said(err), true);
      }
      return;
    }
    const ok = await ask({
      kind: "yesNo",
      title: t("恢复此版本？"),
      body: t("恢复后会替换现在的草稿，需要再次发布才会生效"),
      yes: t("恢复"),
    });
    if (!ok) return;
    if (await face.restoreVersion(v.id)) {
      done(null);
      toast(t("已恢复到草稿，点「发布」生效"));
    } else {
      toast(t("找不到这一版的内容"), true);
    }
  };
  return (
    <Paper title={t("历史版本")} done={done}>
      {g.versions.length === 0 ? (
        <p className="dr-sheet-meta">{t("还没有发布过版本")}</p>
      ) : (
        <ul className="dr-versions">
          {g.versions.map((v) => (
            <li key={v.id}>
              <div className="dr-ver-meta">
                <span className="dr-ver-title">{v.off ? t("已撤下") : v.title || GARDEN(t)}</span>
                <span className="dr-ver-time">{day(v.at)}</span>
              </div>
              {v.off ? null : (
                <div className="dr-ver-acts">
                  {g.handle ? (
                    <a className="dr-ver-link" href={`${addressOf(g)}?v=${v.id}`} target="_blank" rel="noopener">
                      {t("查看")}
                    </a>
                  ) : null}
                  {/* 展示 shows an uploaded version again, written to the city; 恢复 only fills this device's draft. */}
                  {v.kind === "static" && env.closed ? null : (
                    <button type="button" className="dr-ver-link" onClick={() => void restore(v)}>
                      {v.kind === "static" ? t("展示") : t("恢复")}
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Paper>
  );
}

/* ---------- 导出 ---------- */
function Export({ env, done, pageId }: Common & { readonly pageId: string }): ReactNode {
  const { face, g, draft: d, t, toast } = env;
  const page = pageOf(d, pageId);
  const [busy, setBusy] = useState(false);
  const untitled = t("未命名", { $ctx: "标题没写时" });
  const baseName = (d.profile.name || GARDEN(t)).replace(/[/\\:*?"<>|]/g, "_");
  const html = async (): Promise<void> => {
    setBusy(true);
    try {
      const files: Record<string, string> = {};
      for (const [cid, mime] of g.types) {
        if (!mime.startsWith("image/")) continue;
        const url = await face.dataUrl(cid, mime);
        if (url) files[cid] = url;
      }
      const out = g.pub
        ? await exportReading(g.pub, { t, me: g.me, img: (cid) => files[cid] ?? "" })
        : await gardenFile(d, { proofs: g.proofs, t });
      const bytes = new TextEncoder().encode(out).byteLength;
      if (bytes > FILE_BIG) toast(t("文件较大（{mb} MB），但已导出", { mb: (bytes / 1048576).toFixed(1) }));
      face.download(`${baseName}-${stamp()}.html`, out, "text/html;charset=utf-8");
      done(null);
    } catch (e) {
      toast(said(e), true);
      setBusy(false);
    }
  };
  const txt = (body: string, suffix: string): void => {
    face.download(`${baseName}${suffix}.txt`, body, "text/plain;charset=utf-8");
    done(null);
  };
  return (
    <Paper title={t("导出")} done={done}>
      <div className="dr-export-list">
        <button type="button" className="dr-export-item" disabled={busy} onClick={() => void html()}>
          <b>{busy ? t("导出中…") : t("导出整个花园 (.html)")}</b>
          <span>{t("独立文件，浏览器直接打开，也可再次导入编辑")}</span>
        </button>
        {page ? (
          <button type="button" className="dr-export-item" onClick={() => txt(pageText(d, pageId, untitled), "")}>
            <b>{t("导出本页纯文本 (.txt)")}</b>
            <span>{t("只保留文字内容")}</span>
          </button>
        ) : null}
        <button type="button" className="dr-export-item" onClick={() => txt(siteText(d, untitled), `-${stamp()}`)}>
          <b>{t("导出全部纯文本 (.txt)")}</b>
          <span>{t("按目录顺序汇成一份文本")}</span>
        </button>
      </div>
    </Paper>
  );
}

/* ---------- 问一个地址 ---------- */
function AskUrl({ env, done, title, ph, was }: Common & { readonly title: string; readonly ph: string; readonly was: string }): ReactNode {
  const { t } = env;
  const [val, setVal] = useState(was);
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = (): void => {
    const u = cleanHref(val);
    if (!u) {
      setBad(true);
      input.current?.focus();
      return;
    }
    done(u);
  };
  return (
    <Paper title={title} done={() => done(null)}>
      <form
        className="dr-form-sheet"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          type="url"
          className="dr-input"
          placeholder={ph}
          value={val}
          onChange={(e) => {
            setVal(e.target.value);
            setBad(false);
          }}
        />
        {bad ? (
          <p className="dr-form-err" role="alert">
            {t("地址需要以 https:// 或 / 开头")}
          </p>
        ) : null}
        <div className="dr-form-actions">
          {was ? (
            <button type="button" className="dr-ver-link" onClick={() => done("")}>
              {t("移除链接")}
            </button>
          ) : null}
          <button type="button" className="dr-btn" onClick={() => done(null)}>
            {t("取消")}
          </button>
          <button type="submit" className="dr-pub-btn">
            {t("确定")}
          </button>
        </div>
      </form>
    </Paper>
  );
}

/* ---------- 插入视频 ---------- */
function AskVideo({ env, done }: Common): ReactNode {
  const { t } = env;
  const [val, setVal] = useState("");
  const [bad, setBad] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const submit = (): void => {
    const u = cleanHref(val);
    if (!/^https?:/i.test(u)) {
      setBad(true);
      input.current?.focus();
      return;
    }
    done(u);
  };
  return (
    <Paper title={t("视频")} done={() => done(null)}>
      <form
        className="dr-form-sheet"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          type="url"
          className="dr-input"
          placeholder={t("粘贴 YouTube、Bilibili 或 Vimeo 链接")}
          value={val}
          onChange={(e) => {
            setVal(e.target.value);
            setBad(false);
          }}
        />
        {bad ? (
          <p className="dr-form-err" role="alert">
            {t("需要 https:// 开头的视频链接")}
          </p>
        ) : null}
        <div className="dr-form-actions">
          <button type="button" className="dr-btn" onClick={() => file.current?.click()}>
            {t("上传本地视频")}
          </button>
          <input
            ref={file}
            type="file"
            accept="video/mp4,video/webm"
            hidden
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) done({ file: f });
            }}
          />
          <button type="submit" className="dr-pub-btn">
            {t("插入")}
          </button>
        </div>
      </form>
    </Paper>
  );
}
