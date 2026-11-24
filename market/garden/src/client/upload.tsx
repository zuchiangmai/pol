/* 上传网页那一份（/garden/upload）：最近上传的那一版的预览、重新上传；没上传过的显示上传工作区，和让 AI 一起做网页的提示词。
   在花园里改不了，要改就再上传一版。城的主机现在还不收上传的网页：选好了点「发布」，说一句还不行（uploadSite）。 */

import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Check, ChevronDown, Copy } from "lucide-react";
import { type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { FileRef, SiteFile } from "../model.ts";
import type { Env } from "./face.ts";
import { Back, More as MoreIcon } from "./icons.tsx";
import { focused } from "./lib/caret.ts";
import { useDocument } from "./lib/dom.ts";
import { PROMPT_TOOLS, type PromptTool, promptLaunch, promptTool, uploadPrompt } from "./lib/prompt.ts";
import { Chip, FormHint, Forms } from "./status.tsx";

/** What a frame around an uploaded site lets it do: scripts and forms, never this page's origin. */
export const PLOT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/* 选制作工具：按钮点开一列，和插入、块操作同一种弹出框（.dr-pop），不用浏览器自带的下拉框。上下键换、回车选、Esc 和点别处收起 */
function ToolPick({
  value,
  names,
  pick,
  t,
}: {
  readonly value: PromptTool;
  readonly names: Readonly<Record<PromptTool, string>>;
  readonly pick: (key: PromptTool) => void;
  readonly t: Env["t"];
}): ReactNode {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const shut = (): void => {
    setOpen(false);
    ref.current?.querySelector("button")?.focus();
  };
  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [open]);
  useDocument(
    "pointerdown",
    (e) => {
      if (open && !ref.current?.contains(e.target as Node)) setOpen(false);
    },
    [open],
    true,
  );
  const keys = (e: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const i = items.indexOf(focused() as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
      }
      shut();
    }
  };
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <div className="dr-toolpick" ref={ref} data-garden-guide="ai-tool" onKeyDown={open ? keys : undefined}>
      <button
        type="button"
        className="dr-tbtn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("制作工具：{tool}", { tool: names[value] })}
        onClick={() => setOpen(!open)}
      >
        {names[value]}
        <ChevronDown aria-hidden size={14} />
      </button>
      {open ? (
        <div className="dr-pop" role="listbox" aria-label={t("制作工具")}>
          {PROMPT_TOOLS.map((key) => (
            <button
              key={key}
              type="button"
              role="option"
              aria-selected={key === value}
              className={key === value ? "on" : ""}
              onClick={() => {
                pick(key);
                shut();
              }}
            >
              {names[key]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* 一版上传网页，不是服务器照路径给的那一版：按指纹取回文件，排成和上传时一样的预览，关在不透明的框里 */
export function StaticPreview({ env, files, title }: { readonly env: Env; readonly files: unknown; readonly title: string }): ReactNode {
  const { face, t } = env;
  const [shown, setShown] = useState({ document: "", err: "" });
  useEffect(() => {
    let alive = true;
    let got: { close(): void } | null = null;
    face.staticPreview(files).then(
      (p) => {
        if (alive) {
          got = p;
          setShown({ document: p.document, err: "" });
        } else p.close();
      },
      (e: unknown) => {
        if (alive) setShown({ document: "", err: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
      got?.close();
    };
  }, [face, files]);
  if (!shown.document) return <p className="dr-none">{shown.err || t("打开中…")}</p>;
  return <iframe className="dr-plot-frame" srcDoc={shown.document} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}

/** What the person picked to upload, and how far it got. */
interface Picking {
  readonly selection: readonly SiteFile[] | null;
  readonly busy: boolean;
  readonly count: string;
  readonly err: string;
}

/* 上传工作区：拖进来或者选一个 HTML、一个文件夹；选好了说有几个文件，「发布」先问一句（发布花园？），再交给 uploadSite */
function Workspace({
  env,
  last,
  picking,
  select,
  publish,
}: {
  readonly env: Env;
  readonly last: boolean;
  readonly picking: Picking;
  readonly select: (list: readonly File[]) => void;
  readonly publish: () => void;
}): ReactNode {
  const { t } = env;
  const html = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const picked = (input: HTMLInputElement | null): void => {
    if (!input) return;
    select([...(input.files ?? [])]);
    input.value = "";
  };
  return (
    <div>
      <div data-upload-picker="" hidden={last}>
        {/* biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/) */}
        <div
          data-garden-guide="upload"
          className="dr-upload-drop"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the drop zone takes a click and the keyboard as V0.2's did (test/screens/)
          tabIndex={0}
          role="group"
          aria-label={t("上传网页")}
          onClick={(e) => {
            if (!(e.target as Element).closest("button, input")) html.current?.click();
          }}
          onDragOver={(e: DragEvent) => e.preventDefault()}
          onDrop={(e: DragEvent) => {
            e.preventDefault();
            select([...(e.dataTransfer?.files || [])]);
          }}
        >
          {`${t("拖入 HTML 或文件夹")}\n        `}
          <div className="links">
            {/* biome-ignore lint/a11y/useButtonType: the workspace's markup as V0.2 wrote it */}
            <button className="btn primary" data-html="" onClick={() => html.current?.click()}>
              {last ? t("重新上传") : t("选择 HTML")}
            </button>
            {/* biome-ignore lint/a11y/useButtonType: the workspace's markup as V0.2 wrote it */}
            <button className="btn" data-folder="" onClick={() => folder.current?.click()}>
              {t("选择文件夹")}
            </button>
          </div>
          <input ref={html} type="file" accept=".html,.htm,text/html" data-html-input="" hidden onChange={(e) => picked(e.currentTarget)} />
          <input
            ref={folder}
            type="file"
            {...{ webkitdirectory: "" }}
            multiple
            data-folder-input=""
            hidden
            onChange={(e) => picked(e.currentTarget)}
          />
        </div>
        <details className="dr-fold">
          <summary>{t("技术要求")}</summary>
          <p className="meta">{t("文件仅保留至关闭，发布后有链接的人都能看")}</p>
          <p className="meta">{t("预览不支持脚本动态加载资源、模块导入和循环页面链接；发布后保留原文件")}</p>
        </details>
        <div className="links">
          {/* biome-ignore lint/a11y/useButtonType: the workspace's markup as V0.2 wrote it */}
          <button className="btn primary" data-publish="" disabled={picking.busy || !picking.selection} hidden onClick={publish}>
            {t("发布")}
          </button>
        </div>
      </div>
      <div data-garden-guide="preview">
        <iframe className="dr-upload-preview" hidden title={t("预览")} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      </div>
      <section data-garden-guide="warnings" aria-live="polite">
        <p data-count="">{picking.count}</p>
        <ul className="plain" data-warnings="" />
        <label hidden data-ack-label="">
          <input type="checkbox" data-ack="" /> {t("仍然发布")}
        </label>
      </section>
      <p className="say bad" data-err="" role="alert">
        {picking.err}
      </p>
    </div>
  );
}

export function Upload({
  env,
  share,
  more,
}: {
  readonly env: Env;
  readonly share: () => void;
  readonly more: (pageId: string | null, form: "garden" | "static") => void;
}): ReactNode {
  const { face, g, t, toast, ask } = env;
  const last = g.lastUpload;
  const uploads = g.uploads.map((v) => ({ id: v.id, at: v.at, files: v.body.files as Readonly<Record<string, FileRef>> | undefined }));
  const [version, setVersion] = useState("");
  const saved = uploads.find((v) => v.id === version) || uploads[0];
  const s = g.shown;
  const live = !!saved && saved.id === last?.id && s.kind === "static" && g.sent.has(last.id);
  const [selected, setSelected] = useState<boolean | "published">(false);
  const [copied, setCopied] = useState(false);
  const showSavedFrame = !!saved && (selected !== "published" || saved.id !== last?.id);
  useEffect(() => {
    void last?.id;
    setVersion("");
  }, [last?.id]);
  const [tool, setTool] = useState(() => promptTool(g.pref.promptTool));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const [picking, setPicking] = useState<Picking>({ selection: null, busy: false, count: "", err: "" });
  const select = (list: readonly File[]): void => {
    if (!list.length || picking.busy) return;
    void (async () => {
      setPicking({ ...picking, err: "" });
      try {
        const got = await face.siteFiles(list);
        if (!got.some((f) => f.path === "/index.html")) throw new Error(t("根目录需要 index.html"));
        const first = list[0] as File;
        setPicking({
          selection: got,
          busy: false,
          count: `${t("{n} 个文件", { n: got.length })} · ${first.webkitRelativePath?.split("/")[0] || first.name}`,
          err: "",
        });
        setSelected(true);
      } catch (e) {
        setPicking({ ...picking, err: e instanceof Error ? e.message : String(e) });
      }
    })();
  };
  const publish = (): void => {
    const selection = picking.selection;
    if (!selection || picking.busy) return;
    void (async () => {
      setPicking({ ...picking, busy: true, err: "" });
      try {
        if (!(await ask({ kind: "upload" }))) {
          setPicking({ ...picking, busy: false });
          return;
        }
        await face.uploadSite(selection);
        setSelected("published");
        setPicking({ ...picking, busy: false });
      } catch (e) {
        setPicking({ ...picking, busy: false, err: e instanceof Error ? e.message : String(e) });
      }
    })();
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
  const copy = async (): Promise<boolean> => {
    try {
      await face.copy(prompt);
      setCopied(true);
      return true;
    } catch {
      toast(t("复制失败"), true);
      return false;
    }
  };
  const open = (event: MouseEvent): void => {
    if (!launch.copy) return;
    event.preventDefault();
    // A tab is opened during the person's click; it goes to the tool only after the whole prompt is copied.
    face.openAfter(launch.url, copy);
  };
  const unsent = !!last && s.kind === "static" && !g.sent.has(last.id);
  const state = selected === true ? "draft" : s.off ? "off" : !last ? "draft" : unsent ? "unsent" : "";
  const src = `/@${g.handle || g.short}/`;
  const guard = (fn: () => Promise<unknown>) => (): void =>
    void fn().catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  return (
    <div
      className={`frame dr-frame dr-plot dr-upload${selected || saved ? " dr-upload-full" : ""}${saved && (selected === true || (selected === "published" && saved.id !== last?.id)) ? " dr-upload-compare" : ""}`}
    >
      <div className="dr-main">
        <header className="dr-top">
          <button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")}>
            <Back />
          </button>
          <span className="dr-crumbs" />
          <Chip env={env} publish={state} act={state === "unsent" ? [t("重新发布"), guard(face.send)] : null} form="static" />
          <span className="dr-break" />
          <Forms env={env} at="static" />
          <button type="button" className="dr-tbtn" data-reupload hidden={!selected && !saved}>
            {t("重新上传")}
          </button>
          {g.shown.kind && !g.shown.off ? (
            <button type="button" className="dr-btn" onClick={share}>
              {t("分享")}
            </button>
          ) : null}
          <button
            type="button"
            className="dr-btn primary"
            data-upload-publish
            data-garden-guide="publish"
            disabled={picking.busy || !picking.selection}
            onClick={publish}
          >
            {t("发布")}
          </button>
          <button type="button" className="dr-tbtn dr-more" aria-label={t("更多")} onClick={() => more(null, "static")}>
            <MoreIcon />
          </button>
        </header>
        {!selected && !saved ? <FormHint env={env} form="static" /> : null}
        <main className="dr-page dr-upload-workspace">
          <section className="dr-upload-help" hidden={!!selected || !!saved}>
            <h2>{t("让 AI 和你一起做个人网站")}</h2>
            <p>{t("复制或打开提示词，向 AI 提供资料，完成后返回这里上传")}</p>
            {/* 一行：选工具、复制、复制并打开；怎么用由第一次的引导讲，这里不另写说明 */}
            <div className="dr-upload-actions" data-garden-guide="ai-prompt">
              <ToolPick
                value={tool}
                names={tools}
                t={t}
                pick={(key) => {
                  const next = promptTool(key);
                  void face.setPref("promptTool", next).then(
                    () => setTool(next),
                    (e: unknown) => toast(e instanceof Error ? e.message : String(e), true),
                  );
                }}
              />
              <button
                type="button"
                className="dr-tbtn dr-copy-prompt"
                data-prompt
                aria-label={copied ? t("已复制") : t("复制提示词")}
                title={copied ? t("已复制") : t("复制提示词")}
                onClick={() => void copy()}
              >
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                <span aria-hidden>{copied ? t("已复制") : t("复制提示词")}</span>
              </button>
              {launch.url ? (
                <a className="dr-btn primary" data-prompt-open href={launch.url} target="_blank" rel="noopener noreferrer" onClick={open}>
                  {launch.copy ? t("复制并打开") : t("打开工具")}
                </a>
              ) : null}
            </div>
            <div className="dr-upload-promptbox">
              <p id="upload-prompt" className={`dr-upload-prompt${expanded ? "" : " dr-prompt-compact"}`}>
                {prompt}
              </p>
              <button
                type="button"
                className="link"
                aria-expanded={expanded}
                aria-controls="upload-prompt"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? t("收起提示词") : t("展开提示词")}
              </button>
            </div>
            <span className="dr-copy-status" role="status">
              {copied ? t("已复制") : ""}
            </span>
          </section>
          <div className="dr-upload-selection" hidden={!selected && !!saved}>
            {selected ? (
              <h2 className="dr-upload-caption">
                {selected === "published" ? t("已发布", { $ctx: "小标记：发布的就是现在这样" }) : t("未发布")} · {t("HTML 网页")}
              </h2>
            ) : null}
            <Workspace env={env} last={!!last} picking={picking} select={select} publish={publish} />
          </div>
          {saved ? (
            <section className={`dr-upload-saved${showSavedFrame ? "" : " dr-upload-summary"}`}>
              <header className="dr-upload-history">
                <h2>{t("HTML 网页")}</h2>
                <label>
                  {t("历史版本")}
                  <select aria-label={t("已发布的历史版本")} value={saved.id} onChange={(e) => setVersion(e.target.value)}>
                    {uploads.map((v) => (
                      <option key={v.id} value={v.id}>
                        {fmt.dateTime(v.at, { year: "numeric", month: "numeric", day: "numeric", ...clockOpts(), second: "2-digit" })}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="dr-btn" onClick={() => void ask({ kind: "history" })}>
                  {t("历史版本")}
                </button>
              </header>
              {showSavedFrame ? (
                live ? (
                  <iframe className="dr-plot-frame" src={src} title={src} sandbox={PLOT_SANDBOX} referrerPolicy="no-referrer" />
                ) : (
                  <StaticPreview key={saved.id} env={env} files={saved.files} title={src} />
                )
              ) : null}
            </section>
          ) : null}
        </main>
      </div>
    </div>
  );
}
