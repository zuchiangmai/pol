import { shortName } from "@pol/contract/names";
import { Plus, Search, UserRound, X } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Sigil } from "./figures.tsx";
import type { ControlProps } from "./generated-controls.tsx";
import type { GeneratedOption } from "./generated-field.tsx";
import "./generated-people.css";

type PeopleProps = ControlProps & {
  readonly options: readonly GeneratedOption[];
  readonly value: readonly string[];
  readonly onChange: (ids: string[]) => void;
  readonly max?: number | undefined;
  readonly allowManual?: boolean | undefined;
};

function identity(input: string) {
  return input.startsWith("@") ? input.toLowerCase() : input;
}

function person({ value, label, detail, disabled }: GeneratedOption) {
  const readable = (raw = "") => {
    const text = raw.trim();
    return /did:/i.test(text) || (value.startsWith("did:") && text === shortName(value)) ? "" : text;
  };
  const name = readable(label);
  const info = readable(detail);
  const handle = [info, value, name].find((s) => s.startsWith("@") && readable(s));
  const title = name || handle || info;
  return { value, disabled, title, handle, detail: info && info !== title ? info : "" };
}

type Person = ReturnType<typeof person>;

function directory(options: readonly GeneratedOption[]) {
  const people = options.map(person);
  const ids = new Map(people.map((p) => [identity(p.value), p]));
  const handles = new Map<string, Person | undefined>();
  for (const p of people) {
    if (!p.handle) continue;
    const key = identity(p.handle);
    handles.set(key, handles.has(key) ? undefined : p);
  }
  return { people, find: (id: string) => ids.get(identity(id)) ?? handles.get(identity(id)) };
}

function rank(p: Person, term: string, key: string) {
  if (key.startsWith("did:")) return p.value === term ? 0 : -1;
  if (!p.title) return -1;
  if (!key) return 1;
  const handle = p.handle?.toLowerCase() ?? "";
  const fields = key.startsWith("@") ? [handle] : [p.title.toLowerCase(), handle.slice(1), p.detail.toLowerCase()];
  if (fields.includes(key)) return 0;
  if (fields.some((text) => text.startsWith(key))) return 1;
  return fields.some((text) => text.includes(key)) ? 2 : -1;
}

function Mark({ id, size }: { id: string; size: number }) {
  return id.startsWith("did:") ? <Sigil value={id} size={size} /> : <UserRound size={size - 4} aria-hidden />;
}

export function GeneratedPeoplePicker({
  options,
  value,
  label,
  onChange,
  max = 100,
  allowManual = true,
  disabled = false,
  required = false,
  t = (s) => s,
  className = "",
}: PeopleProps) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const restoreSearch = useRef(false);
  const results = useRef<HTMLDivElement>(null);
  const [query, search] = useState("");
  const [active, highlight] = useState<string>();
  const [open, expand] = useState(false);
  const [error, setError] = useState("");
  const term = query.trim();
  const key = term.toLowerCase();
  const { people, find } = useMemo(() => directory(options), [options]);
  const chosen = value.map((id) => find(id) ?? person({ value: id, label: id }));
  const selected = new Set(chosen.map((p) => identity(p.value)));
  const full = max !== 1 && value.length >= max;
  const matches: Person[][] = [[], [], []];
  if (!full && !disabled) {
    for (const p of people) matches[rank(p, term, key)]?.push(p);
  }
  const exact = matches[0]?.length === 1 ? matches[0][0] : undefined;
  const manual = allowManual && !matches[0]?.length && /^(@[\p{L}\p{N}_][\p{L}\p{N}._-]*|did:[a-z0-9]+:[a-zA-Z0-9._:%-]+)$/u.test(term);
  const resultsList = matches
    .flat()
    .filter((p) => !selected.has(identity(p.value)))
    .slice(0, 30);
  const visible = open && resultsList.length > 0;
  const index = resultsList.findIndex((p) => p.value === active);
  const duplicate = selected.has(identity(exact?.value ?? term));
  useLayoutEffect(() => {
    if (visible && index >= 0) results.current?.children.item(index)?.scrollIntoView?.({ block: "nearest" });
  }, [visible, index]);
  useLayoutEffect(() => {
    if (!full && restoreSearch.current) {
      restoreSearch.current = false;
      input.current?.focus();
    }
  }, [full]);
  const reset = () => {
    search("");
    highlight(undefined);
    expand(false);
    setError("");
  };
  const remove = (id: string) => {
    if (disabled) return;
    restoreSearch.current = full;
    reset();
    onChange(value.filter((v) => v !== id));
    input.current?.focus();
  };
  const add = (option = exact) => {
    if (disabled || full) return;
    const id = option?.value ?? term;
    if (option?.disabled || (!option && !manual)) {
      setError(t("Choose a member."));
      return;
    }
    if (selected.has(identity(id))) {
      setError(t("Already selected."));
      return;
    }
    reset();
    onChange(max === 1 ? [id] : [...value, id]);
    input.current?.focus();
  };
  const move = (step: number) => {
    expand(true);
    setError("");
    const n = resultsList.length;
    for (let i = 1; i <= n; i++) {
      const next = ((index < 0 && step < 0 ? 0 : index) + step * i + n) % n;
      const target = resultsList[next];
      if (target && !target.disabled) {
        highlight(target.value);
        return;
      }
    }
  };
  return (
    <fieldset
      data-field="people"
      data-required={required}
      className={`ui-gen-field ui-gen-control ui-gen-people ${className}`}
      disabled={disabled}
    >
      <legend>{label}</legend>
      {value.length > 0 && (
        <div className="ui-gen-chips" aria-live="polite">
          {chosen.map((p, i) => {
            const id = value[i] ?? p.value;
            const name = p.title || `${t("Member")} ${i + 1}`;
            const text = p.detail ? `${name} ${p.detail}` : name;
            return (
              <button type="button" key={id} aria-label={`${t("Remove")} ${text}`} onClick={() => remove(id)}>
                <Mark id={p.value} size={20} />
                <span dir="auto">{name}</span>
                {p.detail && <small dir="auto">{p.detail}</small>}
                <X size={14} aria-hidden />
              </button>
            );
          })}
        </div>
      )}
      {full ? (
        <span role="status">{t("Selection limit reached.")}</span>
      ) : (
        <div className="ui-gen-find">
          <div className="ui-gen-input">
            <Search size={16} aria-hidden />
            <input
              ref={input}
              role="combobox"
              aria-label={label}
              aria-autocomplete="list"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              maxLength={256}
              aria-expanded={visible}
              aria-controls={visible ? listId : undefined}
              aria-activedescendant={visible && index >= 0 ? `${listId}-${index}` : undefined}
              aria-required={required}
              aria-invalid={!!error}
              aria-describedby={error ? `${listId}-error` : undefined}
              value={query}
              placeholder={allowManual ? t("Search or enter @handle") : label}
              onFocus={() => expand(true)}
              onClick={() => expand(true)}
              onBlur={() => {
                highlight(undefined);
                expand(false);
              }}
              onChange={(e) => {
                search(e.target.value);
                highlight(undefined);
                expand(true);
                setError("");
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  move(e.key === "ArrowDown" ? 1 : -1);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (term || index >= 0) add(resultsList[index]);
                } else if (e.key === "Backspace" && !query && value.length && !e.repeat) {
                  e.preventDefault();
                  const last = value.at(-1);
                  if (last) remove(last);
                } else if (e.key === "Escape" && (open || query)) {
                  e.preventDefault();
                  e.stopPropagation();
                  reset();
                }
              }}
            />
            {manual && !duplicate && (
              <button type="button" aria-label={t("Add")} onMouseDown={(e) => e.preventDefault()} onClick={() => add()}>
                <Plus size={18} aria-hidden />
              </button>
            )}
          </div>
          {open && !visible && term && !error && (!manual || duplicate) && (
            <div role="status">{duplicate ? t("Already selected.") : t("No matches.")}</div>
          )}
          {visible && (
            <div ref={results} role="listbox" id={listId} aria-label={label}>
              {resultsList.map((o, i) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={index === i}
                  disabled={o.disabled}
                  tabIndex={-1}
                  id={`${listId}-${i}`}
                  key={o.value}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(o)}
                >
                  <Mark id={o.value} size={26} />
                  <span dir="auto">{o.title || t("Member")}</span>
                  {o.detail && <small dir="auto">{o.detail}</small>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {error && (
        <div id={`${listId}-error`} role="alert">
          {error}
        </div>
      )}
    </fieldset>
  );
}
