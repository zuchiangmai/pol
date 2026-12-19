import { archiveCreditsOf, type CreatorCredits, normalizeLegacyCompilerRole, personSlug, resolvedCreators } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { CreatorEditor, type CreatorEditorProps } from "@pol/ui-kit/creator-editor";
import { Sheet } from "@pol/ui-kit/sheet";
import { Pencil } from "lucide-react";
import { Fragment, useState } from "react";
import type { Archive, Block } from "../model.ts";
import type { ArchiveFace, Names, T } from "./store.ts";

export function named(ids: readonly string[], me: string, names: Names): CreatorEditorProps["people"] {
  return ids
    .map((did) => {
      const handle = names.handle?.(did);
      return { did, name: names.of(did), ...(handle ? { handle } : {}) };
    })
    .sort((a, b) => Number(b.did === me) - Number(a.did === me) || a.name.localeCompare(b.name));
}

export function MaterialCredits({
  w,
  b,
  value,
  names,
  t,
  save,
  articleLanguage,
}: {
  readonly w: Archive;
  readonly b: Block;
  readonly value: CreatorCredits;
  readonly names: Names;
  readonly t: T;
  readonly save: ArchiveFace["setCredits"];
  readonly articleLanguage?: string;
}) {
  const [draft, setDraft] = useState<CreatorCredits | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const creators = resolvedCreators(value.creator, w);
  const submit = async () => {
    if (!save || !draft || busy) return;
    setBusy(true);
    try {
      await save(b.id, draft, articleLanguage);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="ar-credits">
      <span className="ar-sharer-v">
        {creators.map((p, i) => {
          const label = p.name ?? p.did;
          const role = normalizeLegacyCompilerRole(p.roleName);
          const href = p.did ? `/@${personSlug(p.did, names.handle?.(p.did), w.residents).replace(/^@/, "")}` : p.url;
          return (
            <Fragment key={JSON.stringify(p)}>
              {i ? t(", ", { $ctx: "Separator between several names in a list" }) : ""}
              <span className="ar-sharer-n">
                {href ? (
                  <a href={href} rel="noopener noreferrer">
                    {label}
                  </a>
                ) : (
                  label
                )}
                {role ? <small> · {role}</small> : null}
              </span>
            </Fragment>
          );
        })}
        {save ? (
          <Button
            className="ar-sharer-e"
            variant="ghost"
            aria-label={t("Edit creator")}
            onClick={() => {
              setError("");
              setDraft(archiveCreditsOf(value));
            }}
          >
            <Pencil aria-hidden="true" />
          </Button>
        ) : null}
      </span>
      {value.creditText ? (
        <small className="ar-credit-note" dir="auto">
          {value.creditText}
        </small>
      ) : null}
      {draft && save ? (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open && !busy) setDraft(null);
          }}
          title={t("Edit creator")}
          closeLabel={t("Cancel")}
          className="ar-sheet"
          {...(error ? { error } : {})}
          actions={
            <div className="ar-sheet-acts">
              <Button
                variant="primary"
                disabled={busy || (!articleLanguage && b.may.addCreator && !b.may.share && !draft.creator?.length)}
                onClick={() => void submit()}
              >
                {t("Save")}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                {t("Cancel")}
              </Button>
            </div>
          }
        >
          <CreatorEditor
            editRoles
            value={draft}
            onChange={setDraft}
            disabled={busy}
            people={named([...new Set([w.me, b.by, ...(b.inCity ? w.residents : [])].filter(Boolean))], w.me, names)}
          />
        </Sheet>
      ) : null}
    </span>
  );
}
