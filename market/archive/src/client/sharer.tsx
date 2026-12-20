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
import { Menu } from "@pol/ui-kit/menu";
import { Sheet } from "@pol/ui-kit/sheet";
import { Ellipsis, Pencil, UsersRound } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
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

interface BylineProps {
  readonly w: Archive;
  readonly value: CreatorCredits;
  readonly names: Names;
  readonly t: T;
}

export function MaterialByline({ w, value, names, t, edit, contributions }: BylineProps & { edit?: ReactNode; contributions?: ReactNode }) {
  const creators = resolvedCreators(value.creator, w);
  return (
    <span className="ar-credits">
      <span className="ar-sharer-v">
        {creators.map((p, i) => {
          const { label, href } = creatorLink(p, w, names);
          const rawRole = normalizeLegacyCompilerRole(p.roleName);
          const role =
            rawRole === "Speaker" ? t("Speaker") : rawRole === "Author" ? t("Author") : rawRole === "Editor" ? t("Editor") : rawRole;
          return (
            <span key={JSON.stringify(p)} className="ar-sharer-n">
              {href ? (
                <a href={href} rel="noopener noreferrer">
                  {label}
                </a>
              ) : (
                label
              )}
              {role ? <small> · {role}</small> : null}
              {i < creators.length - 1 ? t(", ", { $ctx: "Separator between several names in a list" }) : ""}
            </span>
          );
        })}
        {edit}
      </span>
      {value.creditText ? (
        <small className="ar-credit-note" dir="auto">
          {value.creditText}
        </small>
      ) : null}
      {contributions}
    </span>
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
}: BylineProps & {
  readonly b: Block;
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
  const hasContributions = Boolean(value.contributor?.length || value.agent?.length || value.translator?.length);
  const edit = () => {
    setError("");
    setDraft(archiveCreditsOf(value));
  };
  const show = () => setShowContributions(true);
  const contributionLabel = t("Contributions");
  const article = articleLanguage !== undefined;
  if (!save && (recap || (article && !hasContributions))) return null;
  const collaborators = [...(value.creator ?? []), ...(value.contributor ?? []), ...(value.translator ?? [])];
  const labelOf = (person: { name?: string; did?: string }) => person.name ?? (person.did ? names.of(person.did) : "");
  const partner = (did: string) => labelOf(collaborators.find((p) => p.did === did) ?? { did });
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
    setError("");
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
    <>
      {recap ? (
        <Button
          className={editionLabel ? "ar-sharer-e ar-dk-ic" : "ar-sharer-e"}
          variant="ghost"
          aria-label={editLabel}
          title={editLabel}
          aria-haspopup="dialog"
          onClick={edit}
        >
          {editionLabel ? <Pencil aria-hidden="true" /> : editLabel}
        </Button>
      ) : article ? (
        save && hasContributions ? (
          <Menu
            trigger={
              <button type="button" className="ar-dk-ic" aria-label={t("Creator")} title={t("Creator")}>
                <Ellipsis size={17} aria-hidden="true" />
              </button>
            }
            items={[
              { label: contributionLabel, icon: <UsersRound aria-hidden="true" />, onSelect: show },
              { label: editLabel, icon: <Pencil aria-hidden="true" />, onSelect: edit },
            ]}
          />
        ) : (
          <button
            type="button"
            className="ar-dk-ic"
            aria-label={save ? editLabel : contributionLabel}
            title={save ? editLabel : contributionLabel}
            aria-haspopup="dialog"
            onClick={save ? edit : show}
          >
            {save ? <Pencil size={15} aria-hidden="true" /> : <UsersRound size={16} aria-hidden="true" />}
          </button>
        )
      ) : (
        <MaterialByline
          w={w}
          value={value}
          names={names}
          t={t}
          edit={
            save ? (
              <Button className="ar-sharer-e" variant="ghost" aria-label={editLabel} onClick={edit}>
                <Pencil aria-hidden="true" />
              </Button>
            ) : null
          }
          contributions={
            hasContributions ? (
              <Button className="ar-contributions" variant="ghost" onClick={show}>
                {contributionLabel}
              </Button>
            ) : null
          }
        />
      )}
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
          closable={!busy}
          className="ar-sheet"
          {...(error ? { error } : {})}
          actions={
            <div className="ar-sheet-acts">
              <Button
                variant="primary"
                disabled={busy || (articleLanguage === undefined && b.may.addCreator && !b.may.share && !draft.creator?.length)}
                onClick={() => void submit()}
              >
                {busy ? t("Saving…") : t("Save")}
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
            onChange={(value) => {
              setDraft(value);
              setError("");
            }}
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
    </>
  );
}
