import { useEffect, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { type PreparedEdition, type PreparedGarden, preparedDraft, previewDocument } from "./lib/prepared-garden.ts";
import readCss from "./read/read.css?raw";
import themesCss from "./read/themes.css?raw";
import "./prepared.css";

const t = domain("garden");
interface Api {
  prepared: () => PreparedGarden | null;
  preparedReady: () => boolean;
  preparedPublic: () => boolean;
  preparedError: () => string;
  loadPrepared: () => Promise<void>;
  publishPrepared: (edition: PreparedEdition) => Promise<void>;
  editPrepared: (edition: PreparedEdition) => Promise<void>;
  hidePrepared: () => Promise<void>;
  historyPrepared: () => void;
  preparedShown: () => { kind?: string; off?: boolean };
}

export function PreparedView({ api }: { api: Api }) {
  const prepared = api.prepared();
  const [selected, setSelected] = useState("");
  const [form, setForm] = useState<"html" | "garden">("html");
  const [document, setDocument] = useState("");
  const [working, setBusy] = useState(false);
  const ready = api.preparedReady();
  const busy = working || !ready;
  const [error, setError] = useState("");
  const editions = prepared ? [prepared, ...(prepared.history || [])] : [];
  const edition = editions.find((e) => e.revision === selected) || prepared;
  const draft = edition ? preparedDraft(edition) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept as V0.2 wrote it
  useEffect(() => {
    let alive = true;
    setDocument("");
    if (!edition) return;
    if (form === "html") setDocument(previewDocument(edition.html));
    else if (draft) {
      import("./lib/garden-file.ts")
        .then((m) => m.exportHtml(draft, new Map(), { css: readCss + themesCss }))
        .then((b) => b.text())
        .then((html) => {
          if (alive) setDocument(previewDocument(html));
        })
        .catch(() => {
          if (alive) setError(t("原生园地未通过校验"));
        });
    }
    return () => {
      alive = false;
    };
  }, [edition, form]);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("操作未完成"));
    } finally {
      setBusy(false);
    }
  };
  if (!prepared || !edition)
    return (
      <main className="garden-prepared">
        <a href="/">{t("返回桌面")}</a>
        <p role="status">{api.preparedError() || t("打开中…")}</p>
        <button type="button" onClick={() => void api.loadPrepared()}>
          {t("重试")}
        </button>
      </main>
    );
  const shown = api.preparedShown();
  const publicHtml = api.preparedPublic() || (!shown.off && shown.kind === "static");
  const isPublic = api.preparedPublic() || (!!shown.kind && !shown.off);
  return (
    <main className="garden-prepared">
      <header>
        <a href="/">{t("返回桌面")}</a>
        <h1>{edition.title}</h1>
        <p role="status">
          {!ready
            ? t("打开中…")
            : isPublic
              ? publicHtml
                ? t("当前公开：HTML")
                : shown.kind === "garden"
                  ? t("当前公开：原生园地")
                  : t("公开中")
              : t("当前未公开")}
        </p>
        {ready && isPublic ? (
          <a href={`/@${prepared.owner.slice(0, 16)}/`} target="_blank" rel="noopener noreferrer">
            {t("查看网站")}
          </a>
        ) : null}
        {!ready ? (
          <button type="button" onClick={() => void api.loadPrepared()}>
            {t("重试")}
          </button>
        ) : null}
      </header>
      <nav aria-label={t("版本与发布方式")}>
        <div className="prepared-form">
          <button
            type="button"
            aria-pressed={form === "html"}
            disabled={working}
            onClick={() => {
              setError("");
              setForm("html");
            }}
          >
            HTML
          </button>
          <button
            type="button"
            aria-pressed={form === "garden"}
            disabled={working || !draft}
            onClick={() => {
              setError("");
              setForm("garden");
            }}
          >
            {t("原生园地")}
          </button>
        </div>
        <label>
          {t("运营准备版本")}
          <select
            value={edition.revision || ""}
            disabled={working}
            onChange={(e) => {
              setError("");
              setSelected(e.target.value);
            }}
          >
            {editions.map((e, i) => (
              <option key={e.revision || i} value={e.revision || ""}>
                {i === 0 ? t("最新准备稿") : t("较早准备稿 {n}", { n: i })} · {e.revision?.slice(0, 8) || e.title}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={busy} onClick={api.historyPrepared}>
          {t("已发布的历史版本")}
        </button>
      </nav>
      <div className="prepared-actions">
        {form === "html" ? (
          <button className="btn primary" type="button" disabled={busy} onClick={() => void run(() => api.publishPrepared(edition))}>
            {t("发布 HTML")}
          </button>
        ) : (
          <button className="btn primary" type="button" disabled={busy || !draft} onClick={() => void run(() => api.editPrepared(edition))}>
            {t("在编辑器中修改与发布")}
          </button>
        )}
        <button className="btn" type="button" disabled={busy || !isPublic} onClick={() => void run(api.hidePrepared)}>
          {t("下架当前页面")}
        </button>
        <p>{t("两份内容都会保留，只有发布的那一份对外展示。")}</p>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {document ? (
        <iframe
          key={`${edition.revision}:${form}`}
          title={form === "html" ? "HTML" : t("原生园地")}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={document}
        />
      ) : (
        <p role="status">{t("打开中…")}</p>
      )}
    </main>
  );
}
