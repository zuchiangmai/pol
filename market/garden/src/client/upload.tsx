/* 独立网页工作台（/garden/upload）：
   - 与写作台共享统一顶栏（StudioBar：‹ 花园 ｜ 写作 · 网页 ｜ 更多 · 发布/分享）。
   - 支持拖入或选择单个 .html、整个文件夹、或 .zip 压缩包，实时沙箱预览（含桌面/手机视角切换）并发布至 ctx.files + host pol-garden/site/<name>/。
   - 下方显性承接「用 AI 协作做一个专属网页」卡片（沿用并升格花园内置个人网站设计师提示词与 7 工具一键唤起）。 */

import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { type MenuItem, Menu as UiMenu } from "@pol/ui-kit/menu";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileArchive,
  FileCode2,
  FolderOpen,
  History as HistoryIcon,
  Monitor,
  MoreHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { type DragEvent, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { FileRef, SiteFile } from "../model.ts";
import type { Env } from "./face.ts";
import { PROMPT_TOOLS, type PromptTool, promptLaunch, promptTool, uploadPrompt } from "./lib/prompt.ts";
import { addressOf, formatSpace } from "./sheets.tsx";
import { StudioBar } from "./studio-bar.tsx";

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
  const { face, g, t, toast, ask } = env;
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
  const phonePreview = env.ui.phonePreview;
  const setPhonePreview = env.uiActions.setPhonePreview;

  const [tool, setTool] = useState<PromptTool>(() => promptTool(g.pref.promptTool));
  const [copied, setCopied] = useState(false);
  const showPrompt = env.ui.showPrompt;
  const setShowPrompt = env.uiActions.setShowPrompt;
  const htmlRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);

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
    "claude-desktop": "Claude Code",
    "claude-terminal": "Claude CLI",
    "claude-web": "Claude",
    chatgpt: "ChatGPT",
    gemini: "Gemini",
    other: t("其他"),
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
    ...(g.pub && g.shown.kind === "static" && !env.closed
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
    ...(g.shown.kind && !g.shown.off && !env.closed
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
  // A closed city (zumind 0184) takes no new webpage: no place to drop one, no 重新上传, no 发布 (a sentence says why).
  const showDrop = !env.closed && !selection && (!saved || reuploading);

  return (
    <div className="frame dr-studio">
      <StudioBar
        env={env}
        mode="web"
        right={
          <>
            <UiMenu
              trigger={
                <button type="button" className="dr-bar-ico" aria-label={t("更多")}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
              }
              items={menuItems}
            />
            {env.closed ? (
              <span className="dr-closed">{t("这座城已关闭，不能再发布。")}</span>
            ) : selection ? (
              <button type="button" className="dr-bar-pub" disabled={busy} onClick={() => void doPublish()}>
                {busy ? t("发布中…") : t("发布网页")}
              </button>
            ) : live ? (
              <button type="button" className="dr-bar-share" onClick={() => openCard("share")}>
                {t("分享")}
              </button>
            ) : (
              <button type="button" className="dr-bar-pub" disabled>
                {t("发布")}
              </button>
            )}
          </>
        }
      />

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
              <div className="dr-drop-ico-wrap" aria-hidden="true">
                <UploadCloud size={22} />
              </div>
              <h2>{t("上传独立网页")}</h2>
              <p className="dr-drop-sub">{t("拖入单个 index.html、完整静态文件夹或 .zip 压缩包，立即沙箱预览并发布。")}</p>
              <div className="dr-drop-btns">
                <button type="button" className="dr-btn" onClick={() => htmlRef.current?.click()}>
                  <FileCode2 size={14} aria-hidden="true" />
                  <span>{t("选 HTML")}</span>
                </button>
                <button type="button" className="dr-btn" onClick={() => folderRef.current?.click()}>
                  <FolderOpen size={14} aria-hidden="true" />
                  <span>{t("选文件夹")}</span>
                </button>
                <button type="button" className="dr-btn" onClick={() => zipRef.current?.click()}>
                  <FileArchive size={14} aria-hidden="true" />
                  <span>{t("选 .zip")}</span>
                </button>
                {saved && reuploading ? (
                  <button type="button" className="dr-tbtn" onClick={() => setReuploading(false)}>
                    {t("取消")}
                  </button>
                ) : null}
              </div>
              <input
                ref={htmlRef}
                type="file"
                accept=".html,.htm,text/html"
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
              <input
                ref={zipRef}
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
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
                  <button type="button" className="dr-tbtn" onClick={() => setPhonePreview(!phonePreview)}>
                    {phonePreview ? <Monitor size={13} aria-hidden="true" /> : <Smartphone size={13} aria-hidden="true" />}
                    <span>{phonePreview ? t("桌面预览") : t("手机预览")}</span>
                  </button>
                  <button type="button" className="dr-tbtn" onClick={() => setSelection(null)}>
                    {t("重新选择")}
                  </button>
                </div>
              </header>
              <div className={`dr-up-frame-stage${phonePreview ? " phone" : ""}`}>
                <div className="dr-up-frame-box">
                  <StaticPreview env={env} source={selection} title={t("预览")} />
                </div>
              </div>
            </section>
          ) : saved && !reuploading ? (
            <section className="dr-up-preview-card">
              <header className="dr-up-preview-head">
                <div className="dr-up-preview-info">
                  <span className={`dr-up-badge${live ? " live" : ""}`}>{live ? t("公开中") : t("历史版本")}</span>
                  {g.handle ? (
                    <a className="dr-up-addr" href={addressOf(g)} target="_blank" rel="noopener">
                      {addressOf(g)}
                    </a>
                  ) : null}
                </div>
                <div className="dr-up-preview-acts">
                  <button type="button" className="dr-tbtn" onClick={() => setPhonePreview(!phonePreview)}>
                    {phonePreview ? <Monitor size={13} aria-hidden="true" /> : <Smartphone size={13} aria-hidden="true" />}
                    <span>{phonePreview ? t("桌面预览") : t("手机预览")}</span>
                  </button>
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
                  {env.closed ? null : (
                    <button type="button" className="dr-btn" onClick={() => setReuploading(true)}>
                      {t("重新上传")}
                    </button>
                  )}
                </div>
              </header>
              <div className={`dr-up-frame-stage${phonePreview ? " phone" : ""}`}>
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
              </div>
            </section>
          ) : null}

          <section className="dr-ai-card" aria-label={t("用 AI 协作做网页")}>
            <header className="dr-ai-head">
              <div className="dr-ai-title-wrap">
                <h3 className="dr-ai-title">
                  <Sparkles size={15} aria-hidden="true" />
                  <span>{t("用 AI 协作做一个专属网页")}</span>
                </h3>
                <p className="dr-ai-sub">{t("内置个人网站设计师提示词（已写好沙箱约束），选好工具一键带入。")}</p>
              </div>
              <button type="button" className="dr-tbtn" aria-expanded={showPrompt} onClick={() => setShowPrompt(!showPrompt)}>
                <span>{showPrompt ? t("收起提示词") : t("查看提示词")}</span>
                {showPrompt ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
              </button>
            </header>

            <div className="dr-ai-row">
              <fieldset className="dr-ai-pills" aria-label={t("制作工具")}>
                {PROMPT_TOOLS.map((key) => {
                  const active = key === tool;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      className={`dr-ai-pill${active ? " active" : ""}`}
                      onClick={() => {
                        setTool(key);
                        void face.setPref("promptTool", key);
                      }}
                    >
                      {tools[key]}
                    </button>
                  );
                })}
              </fieldset>

              <div className="dr-ai-actions">
                <button type="button" className="dr-btn" onClick={() => void copyPrompt()}>
                  {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  <span>{copied ? t("已复制") : t("复制提示词")}</span>
                </button>
                {launch.url ? (
                  <a className="dr-pub-btn" href={launch.url} target="_blank" rel="noopener noreferrer" onClick={openTool}>
                    <span>{launch.copy ? t("复制并打开") : t("带提示词打开")}</span>
                    <ExternalLink size={13} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            </div>

            {showPrompt ? <pre className="dr-ai-prompt">{prompt}</pre> : null}

            <p className="dr-ai-steps">
              {t("① 选工具一键带入提示词 → ② 和 AI 聊几句确定风格并生成网页 → ③ 把 HTML、文件夹或 .zip 拖回上方预览发布")}
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
