import { Button } from "@pol/ui-kit/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  draftEntity,
  draftLanguage,
  type EditionPlan,
  type EditionRequest,
  eligibleEditions,
  type TargetEdition,
} from "../edition-lock.ts";
import { accountOf, type PostDraft, type PostSnapshot, type SocialPlatform, targetKey } from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";
import { openDraftInZuPost } from "./zupost-bridge.ts";

export function languageName(language: string, fallback: string): string {
  if (language === "und") return fallback;
  try {
    return new Intl.DisplayNames([language], { type: "language" }).of(language) || language;
  } catch {
    return language;
  }
}

interface EditionSheetProps {
  readonly draft: PostDraft;
  readonly snap: PostSnapshot;
  readonly platforms: Readonly<Record<SocialPlatform, string>>;
  readonly entityId?: string;
  readonly prepare: (input: EditionRequest) => Promise<EditionPlan>;
  readonly close: () => void;
  readonly t: PostTranslate;
}

function capture(draft: PostDraft, snap: PostSnapshot, entityId?: string) {
  const editions = eligibleEditions(draft, snap, entityId);
  const rows = draft.targets.map((target): TargetEdition => {
    const account = accountOf(snap.platforms, target);
    return {
      ...target,
      ...(account?.handle ? { handle: account.handle } : {}),
      draftId: draft.id,
      lang: draftLanguage(draft),
      updatedAt: draft.updatedAt,
    };
  });
  return { editions, rows, updatedAt: draft.updatedAt };
}

export function EditionSheet({ draft, snap, platforms, prepare, close, t, entityId }: EditionSheetProps): ReactNode {
  const [selection, setSelection] = useState(() => capture(draft, snap, entityId));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { editions, rows, updatedAt } = selection;
  const stale =
    updatedAt !== draft.updatedAt ||
    rows.some(
      (row) =>
        snap.drafts.find((d) => d.id === row.draftId)?.updatedAt !== row.updatedAt ||
        accountOf(snap.platforms, row)?.handle !== row.handle ||
        snap.revisions?.some((r) => r.proposed.id === row.draftId),
    );
  const submit = async () => {
    if (busy || stale) return;
    setBusy(true);
    setFailed(false);
    try {
      const entity = draftEntity(snap, rows, entityId);
      const plan = await prepare({ id: draft.id, updatedAt, targetEditions: rows, ...(entity ? { entityId: entity.entityId } : {}) });
      if (!alive.current) return;
      const checked = plan.drafts.find((d) => d.id === draft.id);
      if (!checked || !openDraftInZuPost(checked, plan.drafts, plan.targetEditions, plan)) {
        setFailed(true);
        return;
      }
      close();
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const label = (d: PostDraft) => languageName(draftLanguage(d), t("Original"));
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("Drafts by account")}
      description={t("Choose a saved version for each account. Review it in ZuPost before saving a platform draft.")}
      closeLabel={t("Close")}
      {...(stale
        ? { error: t("The draft changed. Review it again.") }
        : failed
          ? { error: t("Check the connected accounts and saved versions, then try again.") }
          : {})}
      actions={
        <>
          <Button variant="ghost" onClick={close}>
            {t("Cancel")}
          </Button>
          {stale || failed ? (
            <Button
              variant="primary"
              onClick={() => {
                setSelection(capture(draft, snap, entityId));
                setFailed(false);
              }}
            >
              {t("Review again")}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>
              {busy ? t("Checking…") : t("Open in ZuPost")}
            </Button>
          )}
        </>
      }
    >
      {rows.map((row, idx) => {
        const chosen = editions.find((d) => d.id === row.draftId) ?? draft;
        const name = row.handle ? `@${row.handle.replace(/^@/, "")}` : row.account;
        return (
          <div className="ps-edition-row" key={targetKey(row)}>
            <div>
              <strong>
                {platforms[row.platform]} · <bdi>{name}</bdi>
              </strong>
              <span dir="auto">{chosen.title || chosen.lead || t("Untitled Article")}</span>
            </div>
            {editions.length > 1 ? (
              <Select
                value={chosen.id}
                disabled={busy || stale}
                onValueChange={(id) => {
                  const next = editions.find((d) => d.id === id);
                  if (!next) return;
                  setSelection((prev) => ({
                    ...prev,
                    rows: prev.rows.map((r, i) =>
                      i === idx ? { ...r, draftId: next.id, lang: draftLanguage(next), updatedAt: next.updatedAt } : r,
                    ),
                  }));
                }}
              >
                <SelectTrigger aria-label={t("Draft version for {account}", { account: name })}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {editions.map((d) => (
                    <SelectItem key={d.id} value={d.id} hint={d.title || d.lead || t("Untitled Article")}>
                      {label(d)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span>{label(chosen)}</span>
            )}
          </div>
        );
      })}
    </Sheet>
  );
}
