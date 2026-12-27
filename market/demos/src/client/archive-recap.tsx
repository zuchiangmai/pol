import { recapProse } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Field } from "@pol/ui-kit/field";
import "@pol/ui-kit/select.css";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { useEffect, useId, useRef, useState } from "react";
import type { ArchiveRecapResult } from "../archive-recap.ts";
import type { previewDeliverable } from "../model.ts";
import { checkPublicRecap } from "./public-recap.ts";
import { type DemosFace, type DemosProps, outcomeErrorMessage } from "./shared.ts";

type Article = Extract<ReturnType<typeof previewDeliverable>, { kind: "post_article" }>;
type Props = Pick<DemosProps, "go" | "t"> & {
  readonly job: string;
  readonly deliverableId: string;
  readonly article: Article;
  readonly archiveRecap: NonNullable<DemosFace["archiveRecap"]>;
  readonly busy: boolean;
};

type Publication =
  | { kind: "closed" }
  | { kind: "review"; lang: string; error?: string }
  | { kind: "adding"; lang: string }
  | { kind: "saved"; receipt: ArchiveRecapResult; checking: boolean }
  | { kind: "added"; href: string };

function articleLanguage(article: Article) {
  const body = article.blocks
    .filter((block) => block.kind === "paragraph" || block.kind === "quote")
    .map((block) => recapProse(block.text))
    .join(" ");
  const han = body.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = body.match(/\p{Script=Latin}+/gu)?.length ?? 0;
  return han > words ? "zh-Hans" : "en";
}

function articleRoute(href: string, lang: string) {
  const route = /^\/archive\/b\/[a-zA-Z0-9_-]+(?:\?article=([a-zA-Z0-9-]+))?$/.exec(href);
  return route && (!route[1] || route[1] === lang);
}

export function ArchiveRecap({ job, deliverableId, article, archiveRecap, busy, go, t }: Props) {
  const [state, set] = useState<Publication>({ kind: "closed" });
  const [editedWithAgent, setEditedWithAgent] = useState(false);
  const creditId = useId();
  const pending = useRef(false);
  useEffect(() => {
    if (state.kind !== "saved" || !state.checking) return;
    const controller = new AbortController();
    const delays = [600, 1_500, 4_000, 10_000, 30_000];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async (attempt: number) => {
      const verified = await checkPublicRecap(state.receipt, controller.signal);
      if (controller.signal.aborted) return;
      const delay = delays[attempt];
      if (verified) set({ kind: "added", href: state.receipt.href });
      else if (delay === undefined) set({ ...state, checking: false });
      else timer = setTimeout(() => void check(attempt + 1), delay);
    };
    void check(0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [state]);

  if (state.kind === "added") return <Button onClick={() => go(state.href)}>{t("Open Archive")}</Button>;
  if (state.kind === "saved") {
    const { delivery, href, lang } = state.receipt;
    const failed = delivery?.failed ?? [];
    return (
      <>
        <small role="status" title={failed.length ? failed.join("\n") : undefined}>
          {failed.length ? t("Failed") : state.checking ? (delivery?.waiting.length ? t("Syncing…") : t("Checking…")) : t("Saved")}
          {delivery ? ` · ${delivery.total - delivery.waiting.length - failed.length}/${delivery.total}` : ""}
        </small>
        <Button onClick={() => go(href)}>{t("View on this device")}</Button>
        {!state.checking && <Button onClick={() => set({ kind: "review", lang })}>{t("Retry")}</Button>}
      </>
    );
  }

  const publish = async () => {
    if (state.kind !== "review" || busy || pending.current) return;
    pending.current = true;
    const { lang } = state;
    set({ kind: "adding", lang });
    const fallback = t("Couldn’t add to Archive. Try again.");
    try {
      const result = await archiveRecap({ job, deliverableId, lang, ...(editedWithAgent ? { editedWithAgent } : {}) });
      if (!result.ok) {
        set({ kind: "review", lang, error: t(outcomeErrorMessage(result, fallback)) });
      } else if (result.data.lang === lang && articleRoute(result.data.href, lang)) {
        set(
          result.data.pending || result.data.delivery?.state !== "verified"
            ? { kind: "saved", receipt: result.data, checking: Boolean(result.data.delivery && result.data.delivery.failed.length === 0) }
            : { kind: "added", href: result.data.href },
        );
      } else {
        set({ kind: "review", lang, error: fallback });
      }
    } catch {
      set({ kind: "review", lang, error: fallback });
    } finally {
      pending.current = false;
    }
  };

  const adding = state.kind === "adding";
  const close = () => {
    if (pending.current) return;
    setEditedWithAgent(false);
    set({ kind: "closed" });
  };
  return (
    <>
      <Button disabled={busy || adding} onClick={() => set({ kind: "review", lang: articleLanguage(article) })}>
        {t("Add to Archive")}
      </Button>
      {state.kind !== "closed" && (
        <Sheet
          open
          title={t("Add to Archive")}
          description={t("The Recap and linked sources will be public, including the assistant’s model and operator when known.")}
          closeLabel={t("Close")}
          closable={!adding}
          onOpenChange={close}
          error={state.kind === "review" ? (state.error ?? "") : ""}
          actions={
            <>
              <Button variant="ghost" disabled={adding} onClick={close}>
                {t("Cancel")}
              </Button>
              <Button variant="primary" disabled={adding || busy} onClick={() => void publish()}>
                {adding ? t("Adding…") : t("Publish")}
              </Button>
            </>
          }
        >
          <strong className="dm-archive-title" dir="auto">
            {article.title}
          </strong>
          <Field label={t("Language")}>
            <select
              className="ui-select"
              disabled={adding}
              value={state.lang}
              onChange={(e) => set({ kind: "review", lang: e.currentTarget.value })}
            >
              {["zh-Hans", "en"].map((lang) => (
                <option key={lang} value={lang} lang={lang}>
                  {new Intl.DisplayNames([lang], { type: "language" }).of(lang)}
                </option>
              ))}
            </select>
          </Field>
          <label className="dm-archive-credit" htmlFor={creditId}>
            {t("Credit me publicly for editing with Demos")}
            <Switch id={creditId} checked={editedWithAgent} disabled={adding} onCheckedChange={setEditedWithAgent} />
          </label>
        </Sheet>
      )}
    </>
  );
}
