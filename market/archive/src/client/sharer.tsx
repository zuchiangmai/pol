/* 档案馆的分享者（#515）：添加素材的纸（add.tsx）和素材页（block.tsx）都用。
   - SharerName：给人看的名字。居民点了去他的档案馆页面；写上去的名字带链接的，点了在新标签页打开那个链接；不带的只是字。
   - SharerPick：挑分享者的浮层（src/ui/combobox）。第一步从这座城的居民里挑一位，或者打一个名字；
     用名字的（不是居民）进第二步，改名字、填一个链接（可以不填），「完成」交出。现在就是一个名字的，打开直接在第二步，「选择居民」回第一步。
     触发的是一个写着现在的分享者的下拉样子的按钮（添加素材），或者一个「编辑」小按钮（素材页上名字旁边，edit）。
   记录里是 { by: 身份号 } 或 { who: 名字, url? }（fold.ts 的 cleanSharer），这里只交出挑好的那一个，签不签名由用的人管 */
import { Button } from "@pol/ui-kit/button";
import { Combobox, type ComboboxGroup } from "@pol/ui-kit/combobox";
import { Input } from "@pol/ui-kit/input";
import { ChevronDown, Pencil, PenLine, UserRound } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { ArcSharer } from "../model.ts";
import type { T } from "./face.ts";

export type Sharer = ArcSharer;
/* 挑得到的一位：身份号和现在叫的名字 */
export type Person = { readonly id: string; readonly name: string };

/* 名字、链接最多这么长（和 lib/arc.js 的 cleanSharer 一样） */
const MAX = 40;
const URL_MAX = 500;
/* 没打字时列这么多位，打了字列对得上的这么多位 */
const SHOW = 50;
const fold = (s: string) => s.trim().toLocaleLowerCase();

/* 打了字、没挪过就回车：名字和一位居民的名字一样、又只有这一位，就是他；别的都当写的名字。框里没字是 null */
export function typedSharer(text: string, people: readonly Person[]): Sharer | null {
  const name = text.trim().slice(0, MAX);
  if (!name) return null;
  const hits = people.filter((p) => fold(p.name) === fold(name));
  const only = hits.length === 1 ? hits[0] : undefined;
  return only ? { by: only.id } : { who: name };
}

/* 填的链接：空的是 ""；http(s) 开头的照用；像网址（有点、没空格、没写别的协议）的补上 https://；别的是 null（格式不正确） */
export function cleanLink(text: string): string | null {
  const s = text.trim();
  if (!s) return "";
  if (s.length > URL_MAX || /\s/.test(s)) return null;
  if (/^https?:\/\/[^/]/i.test(s)) return s;
  return /^[^/:]+\.[^/:]+/.test(s) ? `https://${s}` : null;
}

/* 浮层第一步的单子：没打字是挑得到的人；打了字是名字对得上的人，再加一项「使用此名字」 */
export function sharerGroups(text: string, people: readonly Person[]): { people: Person[]; free: string } {
  const q = fold(text);
  return { people: (q ? people.filter((p) => fold(p.name).includes(q)) : people).slice(0, SHOW), free: text.trim().slice(0, MAX) };
}

const same = (a: Sharer, b: Sharer): boolean =>
  "by" in a ? "by" in b && a.by === b.by : "who" in b && a.who === b.who && (a.url || "") === (b.url || "");

/* 给人看的分享者：居民去他的档案馆页面，带链接的名字在新标签页打开链接 */
export function SharerName({
  s,
  name,
  className = "ar-sharer-n",
}: {
  readonly s: Sharer;
  readonly name: string;
  readonly className?: string;
}): ReactNode {
  if ("by" in s)
    return (
      <a className={className} href={`/archive/u/${s.by}`}>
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

export type SharerPickProps = {
  readonly value: Sharer;
  /* 按钮上写的名字 */
  readonly name: string;
  readonly people: readonly Person[];
  readonly onPick: (s: Sharer) => void;
  readonly disabled?: boolean;
  /* 「编辑」小按钮（素材页上名字旁边）；不写是写着名字的下拉样子 */
  readonly edit?: boolean;
  readonly className?: string;
  readonly t: T;
};

type Draft = { who: string; url: string; bad: boolean };

export function SharerPick({ value, name, people, onPick, disabled, edit, className, t }: SharerPickProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  /* 第二步：写的名字和它的链接；null 是第一步（挑居民、打名字） */
  const [draft, setDraft] = useState<Draft | null>(null);
  const toDraft = (who: string) => setDraft({ who, url: "who" in value && value.who === who ? value.url || "" : "", bad: false });
  const show = (on: boolean) => {
    if (on) {
      setText("");
      setDraft("who" in value ? { who: value.who, url: value.url || "", bad: false } : null);
    }
    setOpen(on);
  };
  const pick = (s: Sharer) => {
    setOpen(false);
    if (!same(s, value)) onPick(s);
  };
  /* 浮层在纸里时，React 的事件顺着组件树往外传：提交不让它传到纸上去 */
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
    { items: list.map((p) => ({ value: `by:${p.id}`, label: p.name, icon: <UserRound aria-hidden /> })) },
    ...(free ? [{ items: [{ value: `who:${free}`, label: free, hint: t("使用此名字"), icon: <PenLine aria-hidden /> }] }] : []),
  ];
  const panel = draft ? (
    /* 不用浏览器自己的网址校验：它不认没写 https:// 的，这里自己补（cleanLink） */
    <form
      className="ar-sharer-form"
      noValidate
      onSubmit={finish}
      /* Esc 收起浮层：第二步没有 combobox 自己那个框，在纸里时纸也不接这一下（sheet.tsx） */
      onKeyDown={(e) => {
        if (e.key === "Escape") show(false);
      }}
    >
      <Input label={t("名字")} value={draft.who} maxLength={MAX} autoFocus onChange={(e) => setDraft({ ...draft, who: e.target.value })} />
      <Input
        label={t("链接", { $ctx: "输入框：写上去的分享者名字带的一个网址" })}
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
  return (
    <Combobox
      open={open}
      onOpenChange={show}
      label={t("分享者")}
      placeholder={t("搜索居民或输入名字")}
      maxLength={MAX}
      text={text}
      onTextChange={setText}
      groups={groups}
      panel={panel}
      onPick={(v) => (v.startsWith("by:") ? pick({ by: v.slice(3) }) : toDraft(v.slice(4)))}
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
            aria-label={t("编辑分享者")}
          >
            <Pencil aria-hidden />
            {t("编辑")}
          </button>
        ) : (
          <button
            type="button"
            className={className ? `ar-sharer ${className}` : "ar-sharer"}
            disabled={disabled}
            aria-label={t("分享者：{name}", { name })}
          >
            <span className="ar-sharer-n">{name}</span>
            <ChevronDown aria-hidden />
          </button>
        )
      }
    />
  );
}
