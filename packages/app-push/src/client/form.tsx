import { APP_ART, APP_ICONS, appId, CATEGORIES, COLORS, type Manifest, RESERVED_NAMES, SHORT_NAME } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { type ChangeEvent, type ReactNode, useState } from "react";
import { type Code, type Details, type Push, type PushApp, SUMMARY_MAX } from "../model.ts";
import { BLANK, type Draft, type PushProps, type Say } from "./draft.ts";
import { AppIcon, Cap, differences, Err, Group, MissingNote, Needs, none, RecordRows, ServiceRows } from "./parts.tsx";

export type FormProps = Pick<PushProps, "useStore" | "actions" | "t" | "words" | "describe" | "host" | "readFile" | "readFiles"> & {
  readonly push: Push;
};

const length = (text: string): number => [...text].length;
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
export const versionIn = (file: string): string | undefined => /-(\d+\.\d+\.\d+[0-9a-z.-]*)\.[cm]?js$/.exec(file)?.[1];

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

function CodeBox({
  code,
  current,
  readFile,
  readFiles,
  onPick,
  t,
  words,
}: Pick<FormProps, "readFile" | "readFiles" | "t" | "words"> & {
  readonly code: Code | undefined;
  readonly current?: { readonly version: string; readonly size: number };
  readonly onPick: (code: Code) => void;
}): ReactNode {
  const picked = (e: ChangeEvent<HTMLInputElement>): void => {
    const pickedFiles = e.currentTarget.files ? [...e.currentTarget.files] : [];
    e.currentTarget.value = "";
    if (pickedFiles.length === 0) return;
    if (pickedFiles.length === 1) {
      const file = pickedFiles[0];
      if (file) void readFile(file).then(onPick);
      return;
    }
    if (readFiles) {
      void readFiles(pickedFiles).then(onPick);
    } else if (pickedFiles[0]) {
      void readFile(pickedFiles[0]).then(onPick);
    }
  };
  const chunkCount = code?.chunks ? Object.keys(code.chunks).length : 0;
  return (
    <label className="file">
      <span className="fi">
        <Icon name="i-file" />
      </span>
      {code ? (
        <div>
          <b>{code.file}</b>
          {code.manifest ? (
            <div className="sub">{chunkCount > 0 ? `${fmt.bytes(code.size)} · +${chunkCount}` : fmt.bytes(code.size)}</div>
          ) : (
            <Err text={t("This isn’t a pol app file. Choose a packaged app file (.js).")} />
          )}
        </div>
      ) : current ? (
        <div>
          <b>{t("App file for the current version")}</b>
          <div className="sub">{`${current.version} · ${fmt.bytes(current.size)}`}</div>
        </div>
      ) : (
        <div>
          <b>{t("Choose App File")}</b>
        </div>
      )}
      <span className="btn sm">{code || current ? words.health("Change", { $ctx: "import review row" }) : words.echo("Select")}</span>
      <input type="file" multiple accept=".js,.mjs,.cjs,text/javascript" onChange={picked} />
    </label>
  );
}

function SummaryField({
  draft,
  write,
  words,
}: Pick<FormProps, "words"> & { readonly draft: Draft; readonly write: FormProps["actions"]["write"] }): ReactNode {
  const n = length(draft.summary);
  return (
    <TextField
      label={words.kiln("Short description")}
      value={draft.summary}
      onChange={(summary) => write({ summary })}
      end={<span className={n > SUMMARY_MAX ? "end bad" : "end"}>{`${fmt.number(n)} / ${fmt.number(SUMMARY_MAX)}`}</span>}
    />
  );
}

const CATEGORY = { $ctx: "App category" } as const;
function categoryWord(c: string, t: Say): string {
  switch (c) {
    case "活动":
      return t("Events", CATEGORY);
    case "记录":
      return t("Records", CATEGORY);
    case "AI":
      return t("AI", CATEGORY);
    case "空间":
      return t("Spaces", CATEGORY);
    case "工具":
      return t("Tools", CATEGORY);
    default:
      return c;
  }
}

function Category({
  draft,
  write,
  t,
  words,
}: Pick<FormProps, "t" | "words"> & { readonly draft: Draft; readonly write: FormProps["actions"]["write"] }): ReactNode {
  return (
    <Group label={words.podcast("Category")}>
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

function Looks({
  draft,
  write,
  t,
}: Pick<FormProps, "t"> & { readonly draft: Draft; readonly write: FormProps["actions"]["write"] }): ReactNode {
  return (
    <Group label={t("Icon")}>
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

function Preview({
  draft,
  myName,
  t,
  words,
}: Pick<FormProps, "t" | "words"> & { readonly draft: Draft; readonly myName: string }): ReactNode {
  const when = fmt.ago(Date.now());
  return (
    <div className="side">
      <Cap text={t("How it looks in Workshop")} />
      <article className="card">
        <AppIcon icon={draft.icon} color={draft.color} />
        <h4>{draft.title || words.kiln("Name")}</h4>
        <span className="by">{myName ? `${myName} · ${when}` : when}</span>
        <p>{draft.summary || words.kiln("Short description")}</p>
      </article>
    </div>
  );
}

function FormPage({
  form,
  card,
  error,
  buttons,
}: {
  readonly form: ReactNode;
  readonly card: ReactNode;
  readonly error: string | undefined;
  readonly buttons: ReactNode;
}): ReactNode {
  return (
    <>
      <div className="cols">
        {form}
        {card}
      </div>
      <Err text={error} />
      <div className="formfoot">{buttons}</div>
    </>
  );
}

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
  const nameEnd = !d.name ? null : !formed ? (
    <span className="end bad">{words.identity("Unavailable")}</span>
  ) : reserved ? (
    <span className="end bad">{t("Reserved")}</span>
  ) : mineAlready ? (
    <span className="end bad">{t("You already have an app with this name.")}</span>
  ) : (
    <span className="end ok">{words.identity("Available")}</span>
  );
  const nameUnder = mineAlready ? (
    <div className="hint">
      <button
        type="button"
        className="btn sm"
        onClick={() => actions.start({ kind: "edit", id: mineAlready.id }, draftOf(mineAlready, true, d.code))}
      >
        {t("New Version")}
      </button>
    </div>
  ) : (
    <div className="hint">
      {d.name && !formed
        ? t("Use lowercase letters, numbers and hyphens, starting with a letter.")
        : t("Can’t be changed after publishing")}
    </div>
  );
  const write = actions.write;
  const form = (
    <div className="form">
      <Group label={t("App file")}>
        <CodeBox code={d.code} readFile={props.readFile} readFiles={props.readFiles} onPick={pick} t={t} words={words} />
      </Group>
      {ready ? (
        <>
          <div className="two">
            <TextField label={words.kiln("Name")} value={d.title} onChange={(title) => write({ title })} />
            <TextField
              label={words.garden("URL")}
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
            <TextField label={words.kiln("Version")} value={d.version} onChange={(version) => write({ version })} mono />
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
      const id = await publish({
        name,
        title,
        summary,
        category,
        version,
        color,
        icon,
        code: code.text,
        ...(code.chunks ? { chunks: code.chunks } : {}),
      });
      actions.start({ kind: "app", id }, BLANK);
    });
  };
  return (
    <FormPage
      form={form}
      card={<Preview draft={d} myName={push.myName} t={t} words={words} />}
      error={d.error}
      buttons={
        <>
          <button type="button" className="btn ghost" onClick={toList}>
            {words.kernel("Cancel")}
          </button>
          <button
            type="button"
            className="btn accent"
            disabled={busy || !ready || !formed || reserved || mineAlready !== undefined || over || !d.title.trim() || !d.version.trim()}
            onClick={go}
          >
            <Icon name="i-up" />
            {words.kiln("Publish")}
          </button>
        </>
      }
    />
  );
}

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
  const manifest: Manifest | undefined = d.code ? d.code.manifest : { services: l.services, grants: l.grants, types: [] };
  const details = d.code === undefined && version === l.version;
  const repeated = !details && a.versions.some((x) => x.version === version);
  const changed = (["title", "summary", "category", "color", "icon"] as const satisfies readonly (keyof Details)[]).some(
    (k) => d[k] !== l[k],
  );
  const over = length(d.summary) > SUMMARY_MAX;
  const diff = d.code?.manifest ? differences(l, d.code.manifest) : undefined;
  const versionEnd = details ? (
    <span className="end">{words.os("Current version")}</span>
  ) : repeated ? (
    <span className="end bad">{t("Already published")}</span>
  ) : (
    <span className="end">{t("Previous version: {version}", { version: l.version })}</span>
  );
  const shared = { words, describe: props.describe, t, active: push.services };
  const form = (
    <div className="form">
      <Group label={t("App file")}>
        <CodeBox
          code={d.code}
          current={{ version: l.version, size: l.bundleSize ?? bytesOf(l.code) }}
          readFile={props.readFile}
          readFiles={props.readFiles}
          onPick={pick}
          t={t}
          words={words}
        />
      </Group>
      <div className="two">
        <TextField label={words.kiln("Version")} value={d.version} onChange={(v) => write({ version: v })} mono end={versionEnd} />
        {details ? null : <TextField label={words.kiln("Release notes")} value={d.notes} onChange={(notes) => write({ notes })} />}
      </div>
      {diff ? (
        <Group label={t("Changes since the previous version")}>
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
      <TextField label={words.kiln("Name")} value={d.title} onChange={(title) => write({ title })} />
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
      await release(a.id, {
        title,
        summary,
        category,
        color,
        icon,
        version,
        notes,
        code: picked?.text,
        ...(picked?.chunks ? { chunks: picked.chunks } : {}),
      });
      actions.start({ kind: "app", id: a.id }, BLANK);
    });
  };
  return (
    <FormPage
      form={form}
      card={<Preview draft={d} myName={push.myName} t={t} words={words} />}
      error={d.error}
      buttons={
        <>
          <button type="button" className="btn ghost" onClick={back}>
            {words.kernel("Cancel")}
          </button>
          <button
            type="button"
            className="btn accent"
            disabled={busy || !manifest || !version || repeated || over || !d.title.trim() || (details && !changed)}
            onClick={go}
          >
            {details ? null : <Icon name="i-up" />}
            {details ? words.os("Save") : version ? t("Publish {version}", { version }) : words.kiln("Publish")}
          </button>
        </>
      }
    />
  );
}

export function bytesOf(code: string): number {
  return new TextEncoder().encode(code).length;
}
