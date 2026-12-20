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
import { accountOf, type DraftTarget, type PostDraft, type PostSnapshot, type SocialPlatform, targetKey } from "../model.ts";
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
  readonly available?: readonly DraftTarget[];
  readonly assign?: (draft: PostDraft, targets: readonly DraftTarget[]) => Promise<PostDraft>;
  readonly prepare: (input: EditionRequest) => Promise<EditionPlan>;
  readonly close: () => void;
  readonly t: PostTranslate;
}

function capture(draft: PostDraft, snap: PostSnapshot, entityId?: string, available?: readonly DraftTarget[]) {
  const choices = available ?? draft.targets;
  const selected = new Set(draft.targets.map(targetKey));
  const rows = choices.map((target): TargetEdition => {
    const account = accountOf(snap.platforms, target);
    return {
      ...target,
      ...(account?.handle ? { handle: account.handle } : {}),
      draftId: draft.id,
      lang: draftLanguage(draft),
      updatedAt: draft.updatedAt,
    };
  });
  const checked = rows.filter((r) => selected.has(targetKey(r)));
  const projected = available ? { ...draft, targets: checked.length ? checked : rows } : draft;
  const editions = eligibleEditions(projected, snap, entityId);
  return { editions, rows, selected, updatedAt: draft.updatedAt };
}

export function EditionSheet({ draft, snap, platforms, prepare, close, t, entityId, available, assign }: EditionSheetProps): ReactNode {
  const [selection, setSelection] = useState(() => capture(draft, snap, entityId, available));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { editions, rows, updatedAt, selected } = selection;
  const checked = rows.filter((row) => selected.has(targetKey(row)));
  const entity = draftEntity(snap, checked, entityId);
  const mixed = checked.length > 0 && !entity;
  const stale =
    updatedAt !== draft.updatedAt ||
    checked.some(
      (row) =>
        (available && !available.some((target) => targetKey(target) === targetKey(row))) ||
        snap.drafts.find((d) => d.id === row.draftId)?.updatedAt !== row.updatedAt ||
        accountOf(snap.platforms, row)?.handle !== row.handle ||
        snap.revisions?.some((r) => r.proposed.id === row.draftId),
    );
  const submit = async () => {
    if (busy || stale || !checked.length || !entity) return;
    setBusy(true);
    setFailed(false);
    try {
      const targets = checked.map(
        ({ platform, owner, account, holder }): DraftTarget => ({
          platform,
          owner,
          account,
          ...(holder ? { holder } : {}),
        }),
      );
      const changed =
        targets.length !== draft.targets.length ||
        targets.some((target) => !draft.targets.some((existing) => targetKey(existing) === targetKey(target)));
      const current = changed && assign ? await assign(draft, targets) : draft;
      if (!alive.current) return;
      const targetEditions = checked.map((row) => (row.draftId === draft.id ? { ...row, updatedAt: current.updatedAt } : row));
      const plan = await prepare({ id: draft.id, updatedAt: current.updatedAt, targetEditions, entityId: entity.entityId });
      if (!alive.current) return;
      const reviewed = plan.drafts.find((d) => d.id === draft.id);
      if (
        !reviewed ||
        plan.targetEditions.length !== targetEditions.length ||
        !openDraftInZuPost(reviewed, plan.drafts, plan.targetEditions, plan)
      ) {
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
        : mixed
          ? { error: t("Choose accounts from one workspace at a time.") }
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
                setSelection(capture(draft, snap, entityId, available));
                setFailed(false);
              }}
            >
              {t("Review again")}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || !checked.length || mixed} onClick={() => void submit()}>
              {busy ? t("Checking…") : t("Open in ZuPost")}
            </Button>
          )}
        </>
      }
    >
      {rows.map((row, idx) => {
        const key = targetKey(row);
        const enabled = selected.has(key);
        const chosen = editions.find((d) => d.id === row.draftId) ?? draft;
        const name = row.handle ? `@${row.handle.replace(/^@/, "")}` : row.account;
        return (
          <div className="ps-edition-row" key={targetKey(row)}>
            <div>
              {available ? (
                <label className="ps-account-choice">
                  <input
                    type="checkbox"
                    checked={enabled}
                    disabled={busy || stale}
                    onChange={() =>
                      setSelection((prev) => {
                        const next = new Set(prev.selected);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return { ...prev, selected: next };
                      })
                    }
                  />
                  <strong>
                    {platforms[row.platform]} · <bdi>{name}</bdi>
                  </strong>
                </label>
              ) : (
                <strong>
                  {platforms[row.platform]} · <bdi>{name}</bdi>
                </strong>
              )}
              {enabled && (
                <span dir="auto" lang={chosen.lang}>
                  {chosen.title || chosen.lead || t("Untitled Article")}
                </span>
              )}
            </div>
            {!enabled ? null : editions.length > 1 ? (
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
