// 出品's two forms: a new app's, and a change to a published one's (its
// details, a new version, or both). Each field is controlled: what is typed
// goes into the page's store (draft.ts) at once, so the count, whether a
// name is free, the publish button and the workshop card follow the text,
// and words typed halfway are there when the person comes back. The app file
// is picked with the browser's own file input and read by the interface
// plugin (readFile), which says what its manifest asks for.

import { APP_ART, APP_ICONS, appId, CATEGORIES, COLORS, type Manifest, RESERVED_NAMES, SHORT_NAME } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { type ChangeEvent, type ReactNode, useState } from "react";
import { type Code, type Details, type Push, type PushApp, SUMMARY_MAX } from "../model.ts";
import { BLANK, type Draft } from "./draft.ts";
import type { PushProps, Say } from "./face.ts";
import { AppIcon, Cap, differences, Err, Group, MissingNote, Needs, none, RecordRows, ServiceRows } from "./parts.tsx";

export type FormProps = Pick<PushProps, "useStore" | "actions" | "t" | "words" | "describe" | "host" | "readFile"> & {
  readonly push: Push;
};

const length = (text: string): number => [...text].length;
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** The version an app file's name carries (minutes-1.2.0.js). */
export const versionIn = (file: string): string | undefined => /-(\d+\.\d+\.\d+[0-9a-z.-]*)\.[cm]?js$/.exec(file)?.[1];

/**
 * A text input in a box under its caption: the two in one label, so the caption names the input. `end` and `before`
 * stand beside the text inside the box; what goes `under` stands outside the label.
 */
function TextField({
  label,
  value,
  onChange,
  mono = false,
  end,
  before,
  under,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly mono?: boolean;
  readonly end?: ReactNode;
  readonly before?: ReactNode;
  readonly under?: ReactNode;
}): ReactNode {
  const named = (
    <label className="fld">
      <Cap text={label} />
      <div className={mono ? "input mono" : "input"}>
        {before}
        <input value={value} onChange={(e) => onChange(e.target.value)} />
        {end}
      </div>
    </label>
  );
  if (under === undefined) return named;
  return (
    <div className="fld">
      <div>{named}</div>
      {under}
    </div>
  );
}

/**
 * The app file box: pick one, or the one picked, with what went wrong reading it. `current` is what it says
 * before a file is picked, for a published app whose current code is kept unless another file is picked.
 */
function CodeBox({
  code,
  current,
  readFile,
  onPick,
  t,
  words,
}: Pick<FormProps, "readFile" | "t" | "words"> & {
  readonly code: Code | undefined;
  readonly current?: { readonly version: string; readonly size: number };
  readonly onPick: (code: Code) => void;
}): ReactNode {
  const picked = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.currentTarget.files?.[0];
    // The same file picked again is a change too.
    e.currentTarget.value = "";
    if (file) void readFile(file).then(onPick);
  };
  return (
    <label className="file">
      <span className="fi">
        <Icon name="i-file" />
      </span>
      {code ? (
        <div>
          <b>{code.file}</b>
          {code.manifest ? (
            <div className="sub">{fmt.bytes(code.size)}</div>
          ) : (
            <Err text={t("这不是 pol 应用文件。请选择打包好的应用文件（.js）。")} />
          )}
        </div>
      ) : current ? (
        <div>
          <b>{t("当前版本的应用文件")}</b>
          <div className="sub">{`${current.version} · ${fmt.bytes(current.size)}`}</div>
        </div>
      ) : (
        <div>
          <b>{t("选择应用文件")}</b>
        </div>
      )}
      <span className="btn sm">{code || current ? words.health("更换") : words.echo("选择")}</span>
      <input type="file" accept=".js,.mjs,.cjs,text/javascript" onChange={picked} />
    </label>
  );
}

/** The summary, with its count: over the limit the count turns red, and the text is kept as typed. */
function SummaryField({
  draft,
  write,
  words,
}: Pick<FormProps, "words"> & { readonly draft: Draft; readonly write: FormProps["actions"]["write"] }): ReactNode {
  const n = length(draft.summary);
  return (
    <TextField
      label={words.kiln("简介")}
      value={draft.summary}
      onChange={(summary) => write({ summary })}
      end={<span className={n > SUMMARY_MAX ? "end bad" : "end"}>{`${fmt.number(n)} / ${fmt.number(SUMMARY_MAX)}`}</span>}
    />
  );
}

/** The workshop's categories are kept as written (market.ts CATEGORIES) and said in the person's words. */
const CATEGORY = { $ctx: "应用的分类" } as const;
function categoryWord(c: string, t: Say): string {
  switch (c) {
    case "活动":
      return t("活动", CATEGORY);
    case "记录":
      return t("记录", CATEGORY);
    case "AI":
      return t("AI", CATEGORY);
    case "空间":
      return t("空间", CATEGORY);
    case "工具":
      return t("工具", CATEGORY);
    default:
      return c;
  }
}

/** 分类: what the workshop's card shows of the app. */
function Category({
  draft,
  write,
  t,
  words,
}: Pick<FormProps, "t" | "words"> & { readonly draft: Draft; readonly write: FormProps["actions"]["write"] }): ReactNode {
  return (
    <Group label={words.podcast("分类")}>
      <div className="chips">
        {CATEGORIES.map((c) => (
          <button
            type="button"
            key={c}
            className={c === draft.category ? "chip on" : "chip"}
            aria-pressed={c === draft.category}
            onClick={() => write({ category: c })}
          >
            {categoryWord(c, t)}
          </button>
        ))}
      </div>
    </Group>
  );
}

/** 图标: what the person's desktop shows of the app; a picture comes with its own ground, so the color is not used with one. */
function Looks({
  draft,
  write,
  t,
}: Pick<FormProps, "t"> & { readonly draft: Draft; readonly write: FormProps["actions"]["write"] }): ReactNode {
  return (
    <Group label={t("图标")}>
      <div className="picker">
        {COLORS.map((c) => (
          <button
            type="button"
            key={c}
            className={c === draft.color ? `sw ${c} sel` : `sw ${c}`}
            title={c}
            aria-pressed={c === draft.color}
            onClick={() => write({ color: c })}
          />
        ))}
      </div>
      <div className="picker">
        {APP_ICONS.map((g) => (
          <button
            type="button"
            key={g}
            className={g === draft.icon ? "gl sel" : "gl"}
            aria-label={g}
            aria-pressed={g === draft.icon}
            onClick={() => write({ icon: g })}
          >
            <Icon name={g} />
          </button>
        ))}
      </div>
      <div className="picker">
        {APP_ART.map((g) => (
          <button
            type="button"
            key={g}
            className={g === draft.icon ? `gl pic ${g} sel` : `gl pic ${g}`}
            aria-label={g}
            aria-pressed={g === draft.icon}
            onClick={() => write({ icon: g })}
          >
            <Icon name={g} />
          </button>
        ))}
      </div>
    </Group>
  );
}

/** The app's card as the workshop will show it: who published it, by the name on their card, and nothing else. */
function Preview({
  draft,
  myName,
  t,
  words,
}: Pick<FormProps, "t" | "words"> & { readonly draft: Draft; readonly myName: string }): ReactNode {
  const when = fmt.ago(Date.now());
  return (
    <div className="side">
      <Cap text={t("工坊里的样子")} />
      <article className="card">
        <AppIcon icon={draft.icon} color={draft.color} />
        <h4>{draft.title || words.kiln("名称")}</h4>
        <span className="by">{myName ? `${myName} · ${when}` : when}</span>
        <p>{draft.summary || words.kiln("简介")}</p>
      </article>
    </div>
  );
}

/** A form's back link: to the list, or to the app's page. */
export function Crumb({ text, onClick }: { readonly text: string; readonly onClick: () => void }): ReactNode {
  return (
    <button type="button" className="crumb" onClick={onClick}>
      <Icon name="i-left" />
      {text}
    </button>
  );
}

/**
 * A form's page: the fields beside the card it will make, then what went wrong and the buttons, so the card comes
 * before the publish button in reading order, and in one column too.
 */
function FormPage({
  back,
  form,
  card,
  error,
  buttons,
}: {
  readonly back: ReactNode;
  readonly form: ReactNode;
  readonly card: ReactNode;
  readonly error: string | undefined;
  readonly buttons: ReactNode;
}): ReactNode {
  return (
    <>
      {back}
      <div className="cols">
        {form}
        {card}
      </div>
      <Err text={error} />
      <div className="formfoot">{buttons}</div>
    </>
  );
}

/** Runs the form's button: what it throws is said under the form, and the form stays. */
function usePress(fail: (error: string) => void): [busy: boolean, press: (work: () => Promise<void>) => void] {
  const [busy, setBusy] = useState(false);
  const press = (work: () => Promise<void>): void => {
    if (busy) return;
    setBusy(true);
    void work()
      .catch((err: unknown) => fail(said(err)))
      .finally(() => setBusy(false));
  };
  return [busy, press];
}

/** What a published app's form starts with: what its current version says, and for a new version a number to write. */
export function draftOf(a: PushApp, next: boolean, code?: Code): Draft {
  const l = a.latest;
  return {
    ...BLANK,
    code,
    name: a.name,
    title: l.title,
    summary: l.summary,
    category: l.category,
    color: l.color,
    icon: l.icon,
    version: next ? (code && versionIn(code.file)) || "" : l.version,
  };
}

export function NewForm(props: FormProps & { readonly me: string | undefined; readonly publish: PushProps["publish"] }): ReactNode {
  const { useStore, actions, t, words, push, host, me, publish } = props;
  const d = useStore((s) => s.draft);
  const [busy, press] = usePress(actions.fail);
  const pick = (code: Code): void => {
    const guess = /^([a-z][a-z0-9-]*?)(?:-(\d+\.\d+\.\d+[0-9a-z.-]*))?\.[cm]?js$/.exec(code.file);
    actions.write({
      code,
      ...(guess?.[1] && !d.name ? { name: guess[1] } : {}),
      ...(guess?.[2] ? { version: guess[2] } : {}),
    });
  };
  const ready = d.code?.manifest;
  const formed = SHORT_NAME.test(d.name);
  const reserved = formed && RESERVED_NAMES.has(d.name);
  const mineAlready = formed && !reserved && me !== undefined ? push.apps.find((a) => a.id === appId(me, d.name)) : undefined;
  const over = length(d.summary) > SUMMARY_MAX;
  const toList = (): void => actions.open({ kind: "list" });
  // Whether the name can be the app's address, and why not.
  const nameEnd = !d.name ? null : !formed ? (
    <span className="end bad">{words.identity("不可用")}</span>
  ) : reserved ? (
    <span className="end bad">{t("系统保留")}</span>
  ) : mineAlready ? (
    <span className="end bad">{t("你已有同名应用")}</span>
  ) : (
    <span className="end ok">{words.identity("可用")}</span>
  );
  const nameUnder = mineAlready ? (
    <div className="hint">
      <button
        type="button"
        className="btn sm"
        onClick={() => actions.start({ kind: "edit", id: mineAlready.id }, draftOf(mineAlready, true, d.code))}
      >
        {t("发新版本")}
      </button>
    </div>
  ) : (
    <div className="hint">{d.name && !formed ? t("只能用小写字母、数字和连字符，以字母开头") : t("发布后不可更改")}</div>
  );
  const write = actions.write;
  const form = (
    <div className="form">
      <Group label={t("应用文件")}>
        <CodeBox code={d.code} readFile={props.readFile} onPick={pick} t={t} words={words} />
      </Group>
      {ready ? (
        <>
          <div className="two">
            <TextField label={words.kiln("名称")} value={d.title} onChange={(title) => write({ title })} />
            {/* The short name is the app's address: the box shows the address it makes. */}
            <TextField
              label={words.garden("网址")}
              under={nameUnder}
              value={d.name}
              onChange={(name) => write({ name })}
              mono
              end={nameEnd}
              before={<span className="end">{`${host}/`}</span>}
            />
          </div>
          <SummaryField draft={d} write={write} words={words} />
          <div className="two">
            <Category draft={d} write={write} t={t} words={words} />
            <TextField label={words.kiln("版本")} value={d.version} onChange={(version) => write({ version })} mono />
          </div>
          <Looks draft={d} write={write} t={t} />
          <Needs manifest={ready} words={words} describe={props.describe} t={t} active={push.services} />
        </>
      ) : null}
    </div>
  );
  const go = (): void => {
    const code = d.code;
    press(async () => {
      if (!code?.manifest) throw new Error("no code is read");
      const { name, title, summary, category, version, color, icon } = d;
      const id = await publish({ name, title, summary, category, version, color, icon, code: code.text });
      actions.start({ kind: "app", id }, BLANK);
    });
  };
  return (
    <FormPage
      back={<Crumb text={t("出品")} onClick={toList} />}
      form={form}
      card={<Preview draft={d} myName={push.myName} t={t} words={words} />}
      error={d.error}
      buttons={
        <>
          <button type="button" className="btn ghost" onClick={toList}>
            {words.kernel("取消")}
          </button>
          <button
            type="button"
            className="btn accent"
            disabled={busy || !ready || !formed || reserved || mineAlready !== undefined || over || !d.title.trim() || !d.version.trim()}
            onClick={go}
          >
            <Icon name="i-up" />
            {words.kiln("发布")}
          </button>
        </>
      }
    />
  );
}

/**
 * A published app's details, a new version of it, or both. The current version's code is kept until another file
 * is picked: the details alone are written at the current version, and a new number makes a new version.
 */
export function EditForm(props: FormProps & { readonly app: PushApp; readonly release: PushProps["release"] }): ReactNode {
  const { useStore, actions, t, words, push, app: a, release } = props;
  const d = useStore((s) => s.draft);
  const [busy, press] = usePress(actions.fail);
  const l = a.latest;
  const back = (): void => actions.open({ kind: "app", id: a.id });
  const pick = (code: Code): void => {
    const guess = versionIn(code.file);
    actions.write({ code, ...(guess ? { version: guess } : {}) });
  };
  const write = actions.write;
  const version = d.version.trim();
  const code = d.code?.text ?? l.code;
  const manifest: Manifest | undefined = d.code ? d.code.manifest : { services: l.services, grants: l.grants, types: [] };
  // The same code at the current number changes the details only; anything else is a new version.
  const details = code === l.code && version === l.version;
  const repeated = !details && a.versions.some((x) => x.version === version);
  const changed = (["title", "summary", "category", "color", "icon"] as const satisfies readonly (keyof Details)[]).some(
    (k) => d[k] !== l[k],
  );
  const over = length(d.summary) > SUMMARY_MAX;
  const diff = d.code?.manifest ? differences(l, d.code.manifest) : undefined;
  const versionEnd = details ? (
    <span className="end">{words.os("当前版本")}</span>
  ) : repeated ? (
    <span className="end bad">{t("已发布过")}</span>
  ) : (
    <span className="end">{t("上一版 {version}", { version: l.version })}</span>
  );
  const shared = { words, describe: props.describe, t, active: push.services };
  const form = (
    <div className="form">
      <Group label={t("应用文件")}>
        <CodeBox
          code={d.code}
          current={{ version: l.version, size: bytesOf(l.code) }}
          readFile={props.readFile}
          onPick={pick}
          t={t}
          words={words}
        />
      </Group>
      <div className="two">
        <TextField label={words.kiln("版本")} value={d.version} onChange={(v) => write({ version: v })} mono end={versionEnd} />
        {details ? null : <TextField label={words.kiln("更新说明")} value={d.notes} onChange={(notes) => write({ notes })} />}
      </div>
      {diff ? (
        <Group label={t("和上一版的差别")}>
          {diff.services.length + diff.records.length > 0 ? (
            <div className="rows">
              <ServiceRows services={diff.services} added {...shared} />
              <RecordRows access={diff.records} added {...shared} />
            </div>
          ) : (
            <p className="none">{none(words)}</p>
          )}
          <MissingNote services={diff.services} active={push.services} t={t} />
        </Group>
      ) : null}
      <TextField label={words.kiln("名称")} value={d.title} onChange={(title) => write({ title })} />
      <SummaryField draft={d} write={write} words={words} />
      <Category draft={d} write={write} t={t} words={words} />
      <Looks draft={d} write={write} t={t} />
    </div>
  );
  const go = (): void => {
    const picked = d.code;
    press(async () => {
      if (!manifest) throw new Error("no code is read");
      const { title, summary, category, color, icon, notes } = d;
      await release(a.id, { title, summary, category, color, icon, version, notes, code: picked?.text });
      actions.start({ kind: "app", id: a.id }, BLANK);
    });
  };
  return (
    <FormPage
      back={<Crumb text={l.title} onClick={back} />}
      form={form}
      card={<Preview draft={d} myName={push.myName} t={t} words={words} />}
      error={d.error}
      buttons={
        <>
          <button type="button" className="btn ghost" onClick={back}>
            {words.kernel("取消")}
          </button>
          <button
            type="button"
            className="btn accent"
            disabled={busy || !manifest || !version || repeated || over || !d.title.trim() || (details && !changed)}
            onClick={go}
          >
            {details ? null : <Icon name="i-up" />}
            {details ? words.os("保存") : version ? t("发布 {version}", { version }) : words.kiln("发布")}
          </button>
        </>
      }
    />
  );
}

/** The size of an app's code as a file: its UTF-8 bytes. */
export function bytesOf(code: string): number {
  return new TextEncoder().encode(code).length;
}
