import type { ReactNode } from "react";
import type { EntityView, PostScope } from "../entities.ts";
import type { PostTranslate } from "./rail.tsx";

const TONES = 4;

function entityTone(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % TONES;
}

function entityInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const pick =
    words.length > 1 ? `${[...(words[0] ?? "")][0] ?? ""}${[...(words[1] ?? "")][0] ?? ""}` : [...name.trim()].slice(0, 2).join("");
  return pick.toUpperCase();
}

function GridMark(): ReactNode {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="4" y="4" width="7" height="7" rx="1.5" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" />
    </svg>
  );
}

function ScopeButton({
  label,
  hint,
  on,
  waiting,
  broken,
  mark,
  onPick,
  t,
}: {
  readonly label: string;
  readonly hint: string;
  readonly on: boolean;
  readonly waiting: number;
  readonly broken: boolean;
  readonly mark: ReactNode;
  readonly onPick: () => void;
  readonly t: PostTranslate;
}): ReactNode {
  const said = [label, waiting > 0 ? t("{n} to handle", { n: waiting }) : "", broken ? t("An account needs reconnecting") : ""]
    .filter(Boolean)
    .join("，");
  return (
    <button
      type="button"
      className={`ps-scope${on ? " on" : ""}`}
      aria-pressed={on}
      aria-label={said}
      title={hint ? `${said}\n${hint}` : said}
      onClick={onPick}
    >
      <span className="ps-scope-mark">
        {mark}
        {broken ? <span className="ps-scope-broken" aria-hidden="true" /> : null}
      </span>
      <span className="ps-scope-name">{label}</span>
      {waiting > 0 ? (
        <span className="ps-scope-count" aria-hidden="true">
          {waiting > 99 ? "99+" : waiting}
        </span>
      ) : null}
    </button>
  );
}

/** The column on the left of 发布 that switches between all accounts, the person's own, and each entity's. */
export function EntityRail({
  views,
  scope,
  onScope,
  allWaiting,
  mineWaiting,
  t,
}: {
  readonly views: readonly EntityView[];
  readonly scope: PostScope;
  readonly onScope: (scope: PostScope) => void;
  readonly allWaiting: number;
  readonly mineWaiting: number;
  readonly t: PostTranslate;
}): ReactNode {
  return (
    <nav className="ps-entities" aria-label={t("Entities", { $ctx: "Left column of Publish: switch which entity posts" })}>
      <ScopeButton
        label={t("All", { $ctx: "Left column of Publish: all accounts" })}
        hint=""
        on={scope === ""}
        waiting={allWaiting}
        broken={false}
        mark={
          <span className="ps-scope-av all">
            <GridMark />
          </span>
        }
        onPick={() => onScope("")}
        t={t}
      />
      <span className="ps-scope-sep" aria-hidden="true" />
      <ScopeButton
        label={t("Personal Account")}
        hint=""
        on={scope === "me"}
        waiting={mineWaiting}
        broken={false}
        mark={<span className="ps-scope-av me">{t("Me", { $ctx: "Left column of Publish: avatar letter for my own account" })}</span>}
        onPick={() => onScope("me")}
        t={t}
      />
      {views.map((v) => (
        <ScopeButton
          key={v.entity.key}
          label={v.entity.name}
          hint={v.accounts.map((a) => `@${a.handle || a.name}`).join(" · ")}
          on={scope === v.scope}
          waiting={v.waiting}
          broken={v.broken}
          mark={
            <span className="ps-scope-av" data-tone={entityTone(v.entity.key)}>
              {entityInitials(v.entity.name)}
            </span>
          }
          onPick={() => onScope(v.scope)}
          t={t}
        />
      ))}
    </nav>
  );
}
