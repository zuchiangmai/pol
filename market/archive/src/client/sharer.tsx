import {
  archiveCreditsOf,
  type Creator,
  type CreatorCredits,
  normalizeLegacyCompilerRole,
  personSlug,
  resolvedCreators,
} from "@pol/app-kit";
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

export function creatorLink(person: Creator, w: Archive, names: Names) {
  const did = person.did;
  const label = person.name ?? (did ? names.of(did) : "");
  const href = did ? `/@${personSlug(did, names.handle?.(did), w.residents).replace(/^@/, "")}` : person.url;
  return { label, href };
}

export function RecapByline({ speakers, t }: { readonly speakers: readonly ReturnType<typeof creatorLink>[]; readonly t: T }) {
  if (!speakers.length) return null;
  return (
    <div className="ar-credits ar-ms-byline">
      {t("A talk by")}{" "}
      {speakers.map(({ label, href }, i) => (
        <Fragment key={JSON.stringify([href, label, i])}>
          {i ? t(", ", { $ctx: "Separator between several names in a list" }) : ""}
          <bdi>
            {href ? (
              <a href={href} rel="noopener noreferrer">
                {label}
              </a>
            ) : (
              label
            )}
          </bdi>
        </Fragment>
      ))}
    </div>
  );
}

export function MaterialCredits({
  w,
  b,
  value,
  names,
  t,
  save,
  articleLanguage,
  editionLabel,
}: {
  readonly w: Archive;
  readonly b: Block;
  readonly value: CreatorCredits;
  readonly names: Names;
  readonly t: T;
  readonly save: ArchiveFace["setCredits"];
  readonly articleLanguage?: string;
  readonly editionLabel?: string;
}) {
  const [draft, setDraft] = useState<CreatorCredits | null>(null);
  const [showContributions, setShowContributions] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const recap = b.kind === "recap";
  const editLabel = !recap
    ? t("Edit creator")
    : editionLabel
      ? t("Edit credits · {language}", { language: editionLabel })
      : t("Edit work credits");
  const creators = recap ? [] : resolvedCreators(value.creator, w);
  const collaborators = [...(value.creator ?? []), ...(value.contributor ?? []), ...(value.translator ?? [])];
  const labelOf = (person: { name?: string; did?: string }) => person.name ?? (person.did ? names.of(person.did) : "");
  const partner = (did: string) => labelOf(collaborators.find((p) => p.did === did) ?? { did });
  const hasContributions = value.agent || value.contributor || value.translator;
  const contributions =
    hasContributions && (showContributions || (recap && draft)) ? (
      <ul className="ar-contributions-list">
        {value.contributor?.map((p) => (
          <li key={JSON.stringify(p)}>
            <bdi>{labelOf(p)}</bdi> · {p.roleName ?? t("Contributor")}
          </li>
        ))}
        {value.translator?.map((p) => (
          <li key={JSON.stringify(p)}>
            <bdi>{labelOf(p)}</bdi> · {p.roleName ?? t("Translator")}
          </li>
        ))}
        {value.agent?.map((entry) => (
          <li key={JSON.stringify(entry)}>
            <bdi>{entry.name ?? entry.model}</bdi> · {entry.roleName}
            {entry.name && entry.model ? <small dir="auto">{entry.model}</small> : null}
            {entry.operator ? <small dir="auto">{t("Run by {name}", { name: labelOf(entry.operator) })}</small> : null}
            {entry.with ? <small dir="auto">{t("With {names}", { names: entry.with.map(partner).join(", ") })}</small> : null}
          </li>
        ))}
      </ul>
    ) : null;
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
          const { href } = creatorLink(p, w, names);
          const label = p.name ?? p.did;
          const role = normalizeLegacyCompilerRole(p.roleName);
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
            className={editionLabel ? "ar-sharer-e ar-dk-ic" : "ar-sharer-e"}
            variant="ghost"
            aria-label={editLabel}
            title={recap ? editLabel : undefined}
            onClick={() => {
              setError("");
              setDraft(archiveCreditsOf(value));
            }}
          >
            {recap && !editionLabel ? editLabel : <Pencil aria-hidden="true" />}
          </Button>
        ) : null}
      </span>
      {!recap && value.creditText ? (
        <small className="ar-credit-note" dir="auto">
          {value.creditText}
        </small>
      ) : null}
      {!recap && hasContributions ? (
        <Button className="ar-contributions" variant="ghost" onClick={() => setShowContributions(true)}>
          {t("Contributions")}
        </Button>
      ) : null}
      {!recap && showContributions ? (
        <Sheet open onOpenChange={setShowContributions} title={t("Contributions")} closeLabel={t("Close")} className="ar-sheet">
          {contributions}
        </Sheet>
      ) : null}
      {draft && save ? (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open && !busy) setDraft(null);
          }}
          title={editLabel}
          closeLabel={t("Cancel")}
          className="ar-sheet"
          {...(error ? { error } : {})}
          actions={
            <div className="ar-sheet-acts">
              <Button
                variant="primary"
                disabled={busy || (articleLanguage === undefined && b.may.addCreator && !b.may.share && !draft.creator?.length)}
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
          {recap && contributions ? (
            <section>
              <h3>{t("Contributions")}</h3>
              {contributions}
            </section>
          ) : null}
        </Sheet>
      ) : null}
    </span>
  );
}
