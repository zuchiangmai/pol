import { X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import "@pol/ui-theme/tokens.css";
import "./tag-input.css";

const PICKS = 8;

export type TagInputProps = {
  value: string[];
  onChange: (tags: string[]) => void;
  label: string;
  removeLabel: (tag: string) => string;
  placeholder?: string;
  suggestions?: string[];
  max?: number;
  maxLength?: number;
  icon?: ReactNode;
  className?: string;
};

export function TagInput({
  value,
  onChange,
  label,
  removeLabel,
  placeholder,
  suggestions = [],
  max = 3,
  maxLength = 20,
  icon,
  className,
}: TagInputProps) {
  const [q, setQ] = useState("");
  const [lit, setLit] = useState(-1);
  const [shut, setShut] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const id = useId();
  const has = (s: string) => value.some((x) => x.toLowerCase() === s.toLowerCase());
  const want = q.trim().toLowerCase();
  const picks = want ? suggestions.filter((s) => !has(s) && s.toLowerCase().includes(want)).slice(0, PICKS) : [];
  const open = !shut && picks.length > 0;
  const type = (s: string) => {
    setQ(s);
    setLit(-1);
    setShut(false);
  };
  const add = (list: string[]) => {
    const out = [...value];
    for (const x of list) {
      const s = [...x.trim()].slice(0, maxLength).join("").trim();
      if (s && out.length < max && !out.some((y) => y.toLowerCase() === s.toLowerCase())) out.push(s);
    }
    if (out.length > value.length) onChange(out);
    type("");
  };
  const remove = (tag: string) => {
    onChange(value.filter((x) => x !== tag));
    box.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      add([open && lit >= 0 ? (picks[lit] ?? q) : q]);
    } else if (e.key === "Backspace" && !q && value.length) onChange(value.slice(0, -1));
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && open) {
      e.preventDefault();
      const n = picks.length;
      setLit((i) => (e.key === "ArrowDown" ? (i + 1) % n : (i <= 0 ? n : i) - 1));
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setShut(true);
    }
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 键盘用户直接进框
    // biome-ignore lint/a11y/noStaticElementInteractions: 同上
    <div className={className ? `ui-tags ${className}` : "ui-tags"} onClick={(e) => e.target === e.currentTarget && box.current?.focus()}>
      {icon}
      {value.map((x) => (
        <span key={x} className="ui-tag">
          <span className="ui-tag-t">{x}</span>
          <button type="button" aria-label={removeLabel(x)} onClick={() => remove(x)}>
            <X aria-hidden />
          </button>
        </span>
      ))}
      {value.length < max ? (
        <input
          ref={box}
          className="ui-tags-in"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && lit >= 0 ? `${id}-${lit}` : undefined}
          autoComplete="off"
          enterKeyHint="done"
          placeholder={value.length ? undefined : placeholder}
          maxLength={maxLength}
          value={q}
          onChange={(e) => {
            const s = e.target.value;
            const parts = s.split(/[,，]/);
            if (parts.length > 1) {
              add(parts.slice(0, -1));
              setQ(parts.at(-1) ?? "");
            } else type(s);
          }}
          onKeyDown={onKey}
          onBlur={() => q.trim() && add([q])}
        />
      ) : null}
      {open ? (
        <div className="ui-tags-list" id={`${id}-list`} role="listbox" aria-label={label}>
          {picks.map((s, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: 键盘在框里用 ↑↓、回车挑（aria-activedescendant），这一项不接键
            <div
              key={s}
              id={`${id}-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === lit}
              className="ui-tags-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add([s])}
            >
              {s}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
