/* 独立网页上传工作台（/garden/upload）：
   - 支持拖入或选择单个 .html、整个文件夹、或 .zip 压缩包。
   - 选中后立即在沙箱 iframe 中实时预览（staticPreview），再点击「发布」写入 ctx.files 并签名 site/index (kind: "static")。
   - 主机已就绪：发布后由 /.well-known/pol-garden/site/<name>/ 直接托管，并自动挂入 /garden 三列展厅。
   - 保持与编辑器一致的极简三元素顶栏；AI 辅助提示词收折在下方，不喧宾夺主。 */

import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { type MenuItem, Menu as UiMenu } from "@pol/ui-kit/menu";
import { Check, Copy, FileArchive, FolderOpen, History as HistoryIcon, MoreHorizontal, PenLine, Trash2, UploadCloud } from "lucide-react";
import { type DragEvent, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { FileRef, SiteFile } from "../model.ts";
import type { Env } from "./face.ts";
import { Back } from "./icons.tsx";
import { PROMPT_TOOLS, type PromptTool, promptLaunch, promptTool, uploadPrompt } from "./lib/prompt.ts";
import { addressOf, formatSpace } from "./sheets.tsx";

/** What a frame around an uploaded site lets it do: scripts and forms, never this page's origin. */
export const PLOT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

/* 沙箱预览：支持刚选中的本地 SiteFile[]，或已保存历史版本的 FileRef 映射 */
export function StaticPreview({
  env,
  source,
  title,
}: {
  readonly env: Env;
  readonly source: readonly SiteFile[] | Readonly<Record<string, FileRef>>;
  readonly title: string;
}): ReactNode {
  const { face, t } = env;
  const [shown, setShown] = useState({ document: "", err: "" });
  useEffect(() => {
    let alive = true;
    let handle: { close(): void } | null = null;
    setShown({ document: "", err: "" });
    face.staticPreview(source).then(
      (p) => {
        if (alive) {
          handle = p;
          setShown({ document: p.document, err: "" });
        } else {
          p.close();
        }
      },
      (e: unknown) => {
        if (alive) setShown({ document: "", err: said(e) });
      },
    );
    return () => {
      alive = false;
      handle?.close();
    };
  }, [face, source]);

  if (!shown.document) return <p className="dr-none">{shown.err || t("正在生成预览…")}</p>;
  return <iframe className="dr-plot-frame" srcDoc={shown.document} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}

export function Upload({
  env,
  openCard,
}: {
  readonly env: Env;
  readonly openCard: (mode?: "publish" | "share" | "static") => void;
}): ReactNode {
  const { face, g, t, go, toast, ask } = env;
  const last = g.lastUpload;
  const uploads = g.uploads.map((v) => ({ id: v.id, at: v.at, files: v.body.files as Readonly<Record<string, FileRef>> | undefined }));
  const [version, setVersion] = useState("");
  const saved = uploads.find((v) => v.id === version) || uploads[0];
  const live = !!saved && saved.id === last?.id && g.shown.kind === "static" && !g.shown.off && !!g.handle;

  const [selection, setSelection] = useState<readonly SiteFile[] | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dragging, setDragging] = useState(false);
  const [reuploading, setReuploading] = useState(false);

  const [tool, setTool] = useState<PromptTool>(() => promptTool(g.pref.promptTool));
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void last?.id;
    setVersion("");
  }, [last?.id]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const select = (list: readonly File[]): void => {
    if (!list.length || busy) return;
    setErr("");
    void (async () => {
      try {
        const got = await face.siteFiles(list);
        if (!got.some((f) => f.path === "/index.html")) throw new Error(t("根目录需要 index.html"));
        const bytes = got.reduce((sum, f) => sum + f.bytes.byteLength, 0);
        const first = list[0] as File;
        const rootName = first.webkitRelativePath?.split("/")[0] || first.name;
        setSelection(got);
        setLabel(`${rootName} · ${t("{n} 个文件", { n: got.length })} · ${formatBytes(bytes)}`);
        setReuploading(false);
      } catch (e) {
        setErr(said(e));
      }
    })();
  };

  const doPublish = async (): Promise<void> => {
    if (!selection || busy) return;
    setErr("");
    const ok = await ask({ kind: "card", mode: "static" });
    if (!ok) return;
    setBusy(true);
    try {
      await face.uploadSite(selection);
      setSelection(null);
      setLabel("");
      toast(t("独立网页已发布"));
      openCard("share");
    } catch (e) {
      const msg = said(e);
      setErr(msg);
      toast(msg, true);
    } finally {
      setBusy(false);
    }
  };

  const prompt = uploadPrompt(t);
  const launch = promptLaunch(tool, prompt);
  const tools: Record<PromptTool, string> = {
    codex: "Codex",
    "claude-desktop": "Claude Code · Desktop",
    "claude-terminal": "Claude Code · Terminal",
    "claude-web": "Claude · Web",
    chatgpt: "ChatGPT",
    gemini: "Gemini",
    other: t("其他工具"),
  };

  const copyPrompt = async (): Promise<boolean> => {
    try {
      await face.copy(prompt);
      setCopied(true);
      return true;
    } catch {
      toast(t("复制失败"), true);
      return false;
    }
  };

  const openTool = (event: MouseEvent): void => {
    if (!launch.copy) return;
    event.preventDefault();
    face.openAfter(launch.url, copyPrompt);
  };

  const spaceLabel = g.space ? `${t("空间")} ${formatSpace(g.space.used, g.space.quota)}` : "";
  const menuItems: MenuItem[] = [
    {
      label: t("返回信纸写作模式"),
      icon: <PenLine size={15} aria-hidden="true" />,
      onSelect: () => go("/garden/edit"),
    },
    ...(g.pub && g.shown.kind === "static"
      ? [
          {
            label: t("切回展示写作版花园"),
            onSelect: () =>
              void face.showForm("garden").then(
                () => toast(t("已切换回写作版")),
                (e) => toast(said(e), true),
              ),
          },
        ]
      : []),
    {
      label: t("历史版本"),
      icon: <HistoryIcon size={15} aria-hidden="true" />,
      onSelect: () => void ask({ kind: "history" }),
    },
    ...(spaceLabel ? [{ label: spaceLabel, disabled: true, onSelect: () => {} }] : []),
    ...(g.shown.kind && !g.shown.off
      ? [
          {
            label: t("撤下花园"),
            icon: <Trash2 size={15} aria-hidden="true" />,
            danger: true,
            onSelect: () =>
              void ask({
                kind: "yesNo",
                title: t("撤下花园？"),
                body: t("撤下后将从展厅隐去，他人无法访问；历史版本仍会保留。"),
                yes: t("撤下"),
                danger: true,
              }).then((ok) => {
                if (ok)
                  void face.unpublish().then(
                    () => toast(t("已撤下")),
                    (e) => toast(said(e), true),
                  );
              }),
          },
        ]
      : []),
  ];

  const liveSrc = g.handle ? `/.well-known/pol-garden/site/${encodeURIComponent(g.handle)}/` : "";
  const showDrop = !selection && (!saved || reuploading);

  return (
    <div className="frame dr-studio">
      <header className="dr-bar">
        <div className="dr-bar-left">
          <a
            className="dr-back-link"
            href="/garden"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/garden");
            }}
          >
            <Back />
            <span>{t("花园", { $ctx: "应用名：花园，一个人的网站" })}</span>
          </a>
          <span className="dr-bar-sep">/</span>
          <span className="dr-bar-crumb">{t("独立网页")}</span>
        </div>
        <div className="dr-bar-right">
          {saved && !selection ? (
            <button type="button" className="dr-bar-btn" onClick={() => setReuploading((v) => !v)}>
              {reuploading ? t("取消上传") : t("重新上传")}
            </button>
          ) : null}
          <UiMenu
            trigger={
              <button type="button" className="dr-bar-ico" aria-label={t("更多")}>
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>
            }
            items={menuItems}
          />
          {selection ? (
            <button type="button" className="dr-bar-pub" disabled={busy} onClick={() => void doPublish()}>
              {busy ? t("发布中…") : t("发布")}
            </button>
          ) : live ? (
            <button type="button" className="dr-bar-share" onClick={() => openCard("share")}>
              {t("已发布 · 分享")}
            </button>
          ) : (
            <button type="button" className="dr-bar-pub" disabled>
              {t("发布")}
            </button>
          )}
        </div>
      </header>

      <main className="dr-workspace dr-up-workspace">
        <div className="dr-up-shell">
          {err ? (
            <p className="say bad dr-up-err" role="alert">
              {err}
            </p>
          ) : null}

          {showDrop ? (
            <section
              className={`dr-dropzone${dragging ? " over" : ""}`}
              aria-label={t("上传独立网页")}
              onDragOver={(e: DragEvent) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                setDragging(false);
                select([...(e.dataTransfer?.files || [])]);
              }}
            >
              <UploadCloud size={28} className="dr-drop-ico" aria-hidden="true" />
              <h2>{t("上传独立网页")}</h2>
              <p className="dr-drop-sub">{t("拖入单个 HTML 文件、网站文件夹或 .zip 压缩包，根目录需包含 index.html")}</p>
              <div className="dr-drop-btns">
                <button type="button" className="dr-pub-btn" onClick={() => fileRef.current?.click()}>
                  <FileArchive size={14} aria-hidden="true" />
                  <span>{t("选择 HTML 或 .zip")}</span>
                </button>
                <button type="button" className="dr-btn" onClick={() => folderRef.current?.click()}>
                  <FolderOpen size={14} aria-hidden="true" />
                  <span>{t("选择文件夹")}</span>
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".html,.htm,.zip,text/html,application/zip"
                hidden
                onChange={(e) => {
                  select([...(e.currentTarget.files ?? [])]);
                  e.currentTarget.value = "";
                }}
              />
              <input
                ref={folderRef}
                type="file"
                {...{ webkitdirectory: "" }}
                multiple
                hidden
                onChange={(e) => {
                  select([...(e.currentTarget.files ?? [])]);
                  e.currentTarget.value = "";
                }}
              />
              {g.space ? (
                <p className="dr-drop-meta">
                  {t("可用空间")} {formatSpace(g.space.used, g.space.quota)}
                </p>
              ) : null}
            </section>
          ) : null}

          {selection ? (
            <section className="dr-up-preview-card">
              <header className="dr-up-preview-head">
                <div className="dr-up-preview-info">
                  <span className="dr-up-badge">{t("待发布预览")}</span>
                  <span className="dr-up-label">{label}</span>
                </div>
                <div className="dr-up-preview-acts">
                  <button type="button" className="dr-tbtn" onClick={() => setSelection(null)}>
                    {t("重新选择")}
                  </button>
                </div>
              </header>
              <div className="dr-up-frame-box">
                <StaticPreview env={env} source={selection} title={t("预览")} />
              </div>
            </section>
          ) : saved && !reuploading ? (
            <section className="dr-up-preview-card">
              <header className="dr-up-preview-head">
                <div className="dr-up-preview-info">
                  <span className="dr-up-badge live">{live ? t("已发布") : t("历史版本")}</span>
                  {g.handle ? (
                    <a className="dr-up-addr" href={addressOf(g)} target="_blank" rel="noopener">
                      {addressOf(g)}
                    </a>
                  ) : null}
                </div>
                {uploads.length > 1 ? (
                  <select
                    className="dr-up-ver"
                    aria-label={t("已发布的历史版本")}
                    value={saved.id}
                    onChange={(e) => setVersion(e.target.value)}
                  >
                    {uploads.map((v) => (
                      <option key={v.id} value={v.id}>
                        {fmt.dateTime(v.at, { year: "numeric", month: "numeric", day: "numeric", ...clockOpts() })}
                      </option>
                    ))}
                  </select>
                ) : null}
              </header>
              <div className="dr-up-frame-box">
                {live && liveSrc ? (
                  <iframe
                    className="dr-plot-frame"
                    src={liveSrc}
                    title={`/@${g.handle}`}
                    sandbox={PLOT_SANDBOX}
                    referrerPolicy="no-referrer"
                  />
                ) : saved.files ? (
                  <StaticPreview key={saved.id} env={env} source={saved.files} title={addressOf(g)} />
                ) : null}
              </div>
            </section>
          ) : null}

          <details className="dr-ai-fold">
            <summary>{t("用 AI 帮你生成一个单页 HTML 个人网站")}</summary>
            <div className="dr-ai-body">
              <div className="dr-ai-controls">
                <select
                  aria-label={t("制作工具")}
                  value={tool}
                  onChange={(e) => {
                    const next = promptTool(e.target.value);
                    setTool(next);
                    void face.setPref("promptTool", next);
                  }}
                >
                  {PROMPT_TOOLS.map((key) => (
                    <option key={key} value={key}>
                      {tools[key]}
                    </option>
                  ))}
                </select>
                <button type="button" className="dr-btn" onClick={() => void copyPrompt()}>
                  {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  <span>{copied ? t("已复制") : t("复制提示词")}</span>
                </button>
                {launch.url ? (
                  <a className="dr-btn" href={launch.url} target="_blank" rel="noopener noreferrer" onClick={openTool}>
                    {launch.copy ? t("复制并打开") : t("打开工具")}
                  </a>
                ) : null}
              </div>
              <pre className="dr-ai-prompt">{prompt}</pre>
            </div>
          </details>
        </div>
      </main>
    </div>
  );
}
