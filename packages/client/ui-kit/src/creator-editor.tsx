import { type Creator, type CreatorCredits, isCreatorDid, MAX_CREATORS, pruneAgentCollaborators } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "./button.tsx";
import { Combobox, type ComboboxGroup } from "./combobox.tsx";
import { Input } from "./input.tsx";
import { Textarea } from "./textarea.tsx";
import "./creator-editor.css";

const t = domain("pol-shell");
type Person = { readonly did: string; readonly name: string; readonly handle?: string };

export interface CreatorEditorProps {
  readonly value: CreatorCredits;
  readonly onChange: (credits: CreatorCredits) => void;
  readonly people: readonly Person[];
  readonly disabled?: boolean;
  readonly editRoles?: boolean;
}

export function CreatorEditor({ value, onChange, people, disabled, editRoles }: CreatorEditorProps) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(false);
  const [query, setQuery] = useState("");
  const creators = value.creator ?? [];
  const options = useMemo(() => new Map(people.map((p) => [p.did, p])), [people]);
  const needle = query.trim();
  const words = needle.toLowerCase().replace(/^@/, "");
  const selected = new Set(creators.flatMap((p) => p.did ?? []));
  const matches: ComboboxGroup["items"] = [];
  if (open)
    for (const p of options.values()) {
      if (selected.has(p.did)) continue;
      const handle = p.handle?.replace(/^@/, "");
      if (words && ![p.name, handle, p.did].some((s) => s?.toLowerCase().includes(words))) continue;
      if (!isCreatorDid(p.did)) continue;
      matches.push({ value: p.did, label: p.name || handle || p.did, hint: handle ? `@${handle}` : p.did });
      if (matches.length === 30) break;
    }
  const groups: ComboboxGroup[] = [{ items: matches }];
  if (needle && !/^(@|did:)/i.test(needle) && !creators.some((p) => !p.did && p.name === needle)) {
    groups.push({ heading: t("Name only"), items: [{ value: "external", label: needle }] });
  }

  const save = (next: readonly Creator[], creditText = value.creditText) =>
    onChange(
      pruneAgentCollaborators({
        ...(next.length ? { creator: next } : {}),
        ...(creditText?.trim() ? { creditText } : {}),
        ...(value.contributor ? { contributor: value.contributor } : {}),
        ...(value.translator ? { translator: value.translator } : {}),
        ...(value.agent ? { agent: value.agent } : {}),
      }),
    );

  function setRole(index: number, roleName: string) {
    save(
      creators.map((person, i) => {
        if (index !== i) return person;
        const { roleName: _, ...rest } = person;
        return roleName.trim() ? { ...rest, roleName } : rest;
      }),
    );
  }

  function pick(id: string) {
    const person = options.get(id);
    if (disabled || creators.length >= MAX_CREATORS) return;
    if (person && !selected.has(id)) {
      const name = person.name.trim();
      save([...creators, name && name !== id && name.length <= 160 ? { did: id, name } : { did: id }]);
    } else if (id === "external" && needle) {
      save([...creators, { name: needle }]);
    }
    setQuery("");
    setOpen(false);
  }

  return (
    <div className="ui-credit-editor">
      <div className="ui-credit-row">
        {creators.map((p, i) => {
          const name = p.name ?? (p.did ? options.get(p.did)?.name || p.did : "");
          return (
            <div className="ui-credit-name" key={JSON.stringify([i, p.did, p.name, p.type, p.url])}>
              <span>{name}</span>
              {editRoles && (
                <Input
                  aria-label={t("Role for {name}", { name })}
                  placeholder={t("Role")}
                  value={p.roleName ?? ""}
                  maxLength={160}
                  disabled={disabled}
                  onChange={(e) => setRole(i, e.target.value)}
                />
              )}
              {!disabled && (
                <button type="button" aria-label={t("Remove {name}", { name })} onClick={() => save(creators.filter((_, at) => i !== at))}>
                  <X aria-hidden="true" size={14} />
                </button>
              )}
            </div>
          );
        })}
        {!disabled && creators.length < MAX_CREATORS && (
          <Combobox
            label={t("Add Creator")}
            placeholder={t("Name or handle")}
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) setQuery("");
            }}
            trigger={
              <Button variant="ghost">
                <Plus size={15} aria-hidden="true" />
                {t("Add Creator")}
              </Button>
            }
            text={query}
            onTextChange={setQuery}
            groups={groups}
            maxLength={160}
            onPick={pick}
          />
        )}
        {!disabled && !note && !value.creditText && (
          <Button variant="ghost" onClick={() => setNote(true)}>
            {t("Add Credit Line")}
          </Button>
        )}
      </div>
      {(note || value.creditText) && (
        <Textarea
          label={t("Credit line")}
          rows={2}
          disabled={disabled}
          maxLength={2000}
          value={value.creditText ?? ""}
          onChange={(e) => {
            setNote(true);
            save(creators, e.target.value);
          }}
        />
      )}
    </div>
  );
}
