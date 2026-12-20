import { Plus, Search, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ControlProps } from "./generated-controls.tsx";
import type { GeneratedOption } from "./generated-field.tsx";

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
  const results = useRef<HTMLDivElement>(null);
  const [query, search] = useState("");
  const [active, highlight] = useState(-1);
  const [open, expand] = useState(false);
  const [error, setError] = useState("");
  const term = query.trim();
  const key = term.toLowerCase();
  const selected = new Set(value.map(identity));
  const full = max !== 1 && value.length >= max;
  const names = new Map(options.map((o) => [o.value, o.label]));
  const manual = term.startsWith("@") || term.startsWith("did:");
  const exact = manual
    ? options.find((o) => [o.value, o.detail, o.label].some((str) => str && identity(str) === identity(term)))
    : undefined;
  const visible =
    open && !full
      ? options
          .filter((o) => !selected.has(identity(o.value)) && [o.label, o.detail, o.value].some((text) => text?.toLowerCase().includes(key)))
          .slice(0, 12)
      : [];
  const candidate = exact ?? (!manual && visible.length === 1 ? visible[0] : undefined);
  const reset = () => {
    search("");
    highlight(-1);
    expand(false);
    setError("");
  };
  const remove = (id: string) => {
    if (disabled) return;
    reset();
    onChange(value.filter((v) => v !== id));
    input.current?.focus();
  };
  const add = (option?: GeneratedOption) => {
    if (disabled || full) return;
    const found = option ?? candidate;
    const id = found?.value ?? term;
    if (
      found?.disabled ||
      (!found && (!allowManual || !/^(@[\p{L}\p{N}_][\p{L}\p{N}._-]*|did:[a-z0-9]+:[a-zA-Z0-9._:%-]+)$/u.test(term)))
    ) {
      setError(t("Enter a handle or DID."));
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
    if (!visible.length) return;
    for (let i = 1; i <= visible.length; i++) {
      const next = ((active < 0 && step < 0 ? 0 : active) + step * i + visible.length) % visible.length;
      if (!visible[next]?.disabled) {
        highlight(next);
        results.current?.children.item(next)?.scrollIntoView?.({ block: "nearest" });
        return;
      }
    }
  };
  return (
    <fieldset data-field="people" data-required={required} className={`ui-gen-field ui-gen-control ${className}`} disabled={disabled}>
      <legend>{label}</legend>
      {value.length > 0 && (
        <div className="ui-gen-chips">
          {value.map((id) => {
            const name = names.get(id) ?? id;
            return (
              <button type="button" key={id} aria-label={`${t("Remove")} ${name}`} onClick={() => remove(id)}>
                <span dir="auto">{name}</span>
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
              maxLength={256}
              aria-expanded={!!visible.length}
              aria-controls={visible.length ? listId : undefined}
              aria-activedescendant={visible[active] ? `${listId}-${active}` : undefined}
              aria-required={required}
              aria-invalid={!!error}
              aria-describedby={error ? `${listId}-error` : undefined}
              value={query}
              placeholder={allowManual ? t("Search or enter @handle") : label}
              onFocus={() => expand(true)}
              onBlur={() => {
                highlight(-1);
                expand(false);
              }}
              onChange={(e) => {
                search(e.target.value);
                highlight(-1);
                expand(true);
                setError("");
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  move(e.key === "ArrowDown" ? 1 : -1);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (term || active >= 0) add(visible[active]);
                } else if (e.key === "Escape" && (open || query)) {
                  e.preventDefault();
                  e.stopPropagation();
                  reset();
                }
              }}
            />
            {term && (
              <button type="button" aria-label={t("Add")} onMouseDown={(e) => e.preventDefault()} onClick={() => add()}>
                <Plus size={18} aria-hidden />
              </button>
            )}
          </div>
          {!!visible.length && (
            <div ref={results} role="listbox" id={listId} aria-label={label}>
              {visible.map((o, i) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={active === i}
                  disabled={o.disabled}
                  tabIndex={-1}
                  id={`${listId}-${i}`}
                  key={o.value}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(o)}
                >
                  <span dir="auto">{o.label}</span>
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
