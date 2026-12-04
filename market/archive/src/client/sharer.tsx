import { personSlug } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Combobox, type ComboboxGroup } from "@pol/ui-kit/combobox";
import { Input } from "@pol/ui-kit/input";
import { ChevronDown, Pencil, PenLine, UserRound, X } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { ArcSharer } from "../model.ts";
import type { T } from "./face.ts";

export type Sharer = ArcSharer;
export type Person = { readonly id: string; readonly name: string };

const MAX = 40;
const URL_MAX = 500;
const SHOW = 50;
const fold = (s: string) => s.trim().toLocaleLowerCase();

function typedSharer(text: string, people: readonly Person[]): Sharer | null {
  const name = text.trim().slice(0, MAX);
  if (!name) return null;
  const hits = people.filter((p) => fold(p.name) === fold(name));
  const only = hits.length === 1 ? hits[0] : undefined;
  return only ? { by: only.id } : { who: name };
}

function cleanLink(text: string): string | null {
  const s = text.trim();
  if (!s) return "";
  if (s.length > URL_MAX || /\s/.test(s)) return null;
  if (/^https?:\/\/[^/]/i.test(s)) return s;
  return /^[^/:]+\.[^/:]+/.test(s) ? `https://${s}` : null;
}

function sharerGroups(text: string, people: readonly Person[]): { people: Person[]; free: string } {
  const q = fold(text);
  return { people: (q ? people.filter((p) => fold(p.name).includes(q)) : people).slice(0, SHOW), free: text.trim().slice(0, MAX) };
}

const same = (a: Sharer | null, b: Sharer | null): boolean =>
  a === null || b === null
    ? a === b
    : "by" in a
      ? "by" in b && a.by === b.by
      : "who" in b && a.who === b.who && (a.url || "") === (b.url || "");

export function SharerName({
  s,
  name,
  personHref,
  className = "ar-sharer-n",
}: {
  readonly s: Sharer;
  readonly name: string;
  readonly personHref?: (did: string) => string;
  readonly className?: string;
}): ReactNode {
  if ("by" in s)
    return (
      <a className={className} href={personHref ? personHref(s.by) : `/archive/u/${personSlug(s.by)}`}>
        {name}
      </a>
    );
  if (s.url)
    return (
      <a className={className} href={s.url} target="_blank" rel="noopener noreferrer">
        {name}
      </a>
    );
  return <span className={className}>{name}</span>;
}

type SharerPickProps = {
  readonly value: Sharer | null;
  readonly name: string;
  readonly people: readonly Person[];
  readonly onPick: (s: Sharer | null) => void;
  readonly disabled?: boolean;
  readonly edit?: boolean;
  readonly className?: string;
  readonly t: T;
};

type Draft = { who: string; url: string; bad: boolean };

export function SharerPick({ value, name, people, onPick, disabled, edit, className, t }: SharerPickProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const toDraft = (who: string) => setDraft({ who, url: value && "who" in value && value.who === who ? value.url || "" : "", bad: false });
  const show = (on: boolean) => {
    if (on) {
      setText("");
      setDraft(value && "who" in value ? { who: value.who, url: value.url || "", bad: false } : null);
    }
    setOpen(on);
  };
  const pick = (s: Sharer | null) => {
    setOpen(false);
    if (!same(s, value)) onPick(s);
  };
  const finish = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draft) return;
    const who = draft.who.trim().slice(0, MAX);
    const url = cleanLink(draft.url);
    if (!who) return;
    if (url === null) return setDraft({ ...draft, bad: true });
    pick(url ? { who, url } : { who });
  };
  const { people: list, free } = sharerGroups(text, people);
  const groups: ComboboxGroup[] = [
    ...(value && !free ? [{ items: [{ value: "none", label: t("未指定"), hint: t("清除创作者"), icon: <X aria-hidden /> }] }] : []),
    { items: list.map((p) => ({ value: `by:${p.id}`, label: p.name, icon: <UserRound aria-hidden /> })) },
    ...(free ? [{ items: [{ value: `who:${free}`, label: free, hint: t("使用此名字"), icon: <PenLine aria-hidden /> }] }] : []),
  ];
  const panel = draft ? (
    <form
      className="ar-sharer-form"
      noValidate
      onSubmit={finish}
      onKeyDown={(e) => {
        if (e.key === "Escape") show(false);
      }}
    >
      <Input label={t("名字")} value={draft.who} maxLength={MAX} autoFocus onChange={(e) => setDraft({ ...draft, who: e.target.value })} />
      <Input
        label={t("链接", { $ctx: "Input field: a URL carried by the sharer's name" })}
        type="url"
        inputMode="url"
        placeholder="https://"
        value={draft.url}
        maxLength={URL_MAX}
        error={draft.bad ? t("链接格式不正确") : undefined}
        onChange={(e) => setDraft({ ...draft, url: e.target.value, bad: false })}
      />
      <div className="ar-sharer-acts">
        <Button variant="ghost" onClick={() => setDraft(null)}>
          {t("选择居民")}
        </Button>
        <Button variant="primary" type="submit" disabled={!draft.who.trim()}>
          {t("完成")}
        </Button>
      </div>
    </form>
  ) : undefined;
  const shown = name || t("未指定");
  return (
    <Combobox
      open={open}
      onOpenChange={show}
      label={t("创作者")}
      placeholder={t("搜索居民或输入创作者名字")}
      maxLength={MAX}
      text={text}
      onTextChange={setText}
      groups={groups}
      panel={panel}
      onPick={(v) => (v === "none" ? pick(null) : v.startsWith("by:") ? pick({ by: v.slice(3) }) : toDraft(v.slice(4)))}
      onEnter={(s) => {
        const got = typedSharer(s, people);
        if (got && "by" in got) pick(got);
        else if (got) toDraft(got.who);
      }}
      trigger={
        edit ? (
          <button
            type="button"
            className={className ? `ar-sharer-e ${className}` : "ar-sharer-e"}
            disabled={disabled}
            aria-label={t("编辑创作者")}
          >
            <Pencil aria-hidden />
            {t("编辑")}
          </button>
        ) : (
          <button
            type="button"
            className={className ? `ar-sharer ${className}` : "ar-sharer"}
            disabled={disabled}
            aria-label={t("创作者：{name}", { name: shown })}
          >
            <span className={name ? "ar-sharer-n" : "ar-sharer-n ar-sharer-none"}>{shown}</span>
            <ChevronDown aria-hidden />
          </button>
        )
      }
    />
  );
}
