/* 标签框：一个框，标签是框里的小块，各带一个 ×（念「移除标签」由用的人给 removeLabel）；后面接着打字。
   回车或逗号（中英文的都算）把打的字变成一块；框空着按退格删最后一块；离开框时打了一半的字也变成一块，不丢。
   打字时框下面落下一张单子（suggestions 里对得上打的、还没加的，最多 8 项），点一项、或 ↑↓ 挪到一项回车就加那一项，Esc 收起。
   不分大小写去重；最多 max 块（满了框就藏起来），每块最多 maxLength 个字（框打到这么多就打不进了），块里的字写全，长了折行，不省略。
   中文输入法选字时的回车不算。框的样子由用的人加 className，前面的图标给 icon */
import { X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import "@pol/ui-theme/tokens.css";
import "./tag-input.css";

/* 单子最多列几项 */
const PICKS = 8;

export type TagInputProps = {
  value: string[];
  onChange: (tags: string[]) => void;
  /* 框念的名字 */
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
  /* 加上几块：去首尾空格、截到 maxLength 个字、去重、到 max 为止 */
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
    /* 点框里空着的地方也落到打字的地方；键盘直接 Tab 到框里，这一层不用接键 */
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
            /* 打了逗号：逗号前面的变成块，后面的留在框里 */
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
              /* 按下去不让框失焦（失焦会把打的字先变成块） */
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
