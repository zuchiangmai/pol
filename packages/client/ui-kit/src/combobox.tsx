/* 带输入框的浮层：照 shadcn/ui 的 Combobox 拼（浮层 + cmdk 的列表），点 trigger 弹出，顶上一个能打字的框，下面一组组可选的。
   框里的字由用的人管（text、onTextChange）；单子也由用的人给（groups，cmdk 不再筛），各项可以带图标、一行小字（hint）。
   点一项、或用方向键挪到一项回车，交出那一项（onPick）；打了字没挪过就回车，交出打的字（onEnter）；Esc 收起。footer 放在单子下面（比如数据来源）。
   panel 给了就不画框和单子，浮层里换成它（挑完一项还要再填几样的第二步，比如档案馆分享者的名字和链接）。
   浮层总在按钮下面：按钮下面放不下（不到 ROOM）就先把按钮滚到上面再打开（按钮上留多少由用的人写 scroll-margin-top） */
import { Command } from "cmdk";
import { type ReactNode, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import "@pol/ui-theme/tokens.css";
import "./combobox.css";

/* 按钮下面至少要留这么多（px），浮层才放得下 */
const ROOM = 340;

export type ComboboxItem = { value: string; label: ReactNode; hint?: ReactNode; icon?: ReactNode; title?: string };
export type ComboboxGroup = { heading?: string; items: ComboboxItem[] };

export type ComboboxProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  /* 浮层和框念的名字 */
  label: string;
  placeholder?: string | undefined;
  maxLength?: number;
  text: string;
  onTextChange: (text: string) => void;
  groups: ComboboxGroup[];
  onPick: (value: string) => void;
  onEnter?: (text: string) => void;
  footer?: ReactNode;
  /* 浮层里换成这一块（不画框和单子） */
  panel?: ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
};

export function Combobox({
  open,
  onOpenChange,
  trigger,
  label,
  placeholder,
  maxLength,
  text,
  onTextChange,
  groups,
  onPick,
  onEnter,
  footer,
  panel,
  align = "start",
  className,
}: ComboboxProps) {
  const [lit, setLit] = useState("");
  /* 用方向键挪过：回车选亮着的那一项；没挪过：回车交出打的字 */
  const [nav, setNav] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const show = (on: boolean) => {
    if (on) {
      setNav(false);
      const box = anchor.current?.getBoundingClientRect();
      if (box && window.innerHeight - box.bottom < ROOM) anchor.current?.scrollIntoView({ block: "start" });
    }
    onOpenChange(on);
  };
  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverTrigger asChild ref={anchor}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent className={className ? `ui-combo ${className}` : "ui-combo"} side="bottom" align={align} aria-label={label}>
        {panel ?? (
          <Command shouldFilter={false} loop value={lit} onValueChange={setLit} label={label} data-nav={nav}>
            <Command.Input
              className="ui-combo-input"
              autoComplete="off"
              aria-label={label}
              placeholder={placeholder}
              maxLength={maxLength}
              value={text}
              onValueChange={(s) => {
                setNav(false);
                onTextChange(s);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") setNav(true);
                /* Esc 自己收起：放在弹出的纸里时，纸先接了这一下（sheet.tsx），Radix 的浮层就不收了 */ else if (e.key === "Escape")
                  show(false);
                else if (e.key === "Enter" && !nav && onEnter) {
                  e.preventDefault();
                  onEnter(text);
                }
              }}
            />
            <Command.List className="ui-combo-list">
              {groups.map((g, gi) =>
                g.items.length ? (
                  <Command.Group key={g.heading || gi} heading={g.heading} className="ui-combo-group">
                    {g.items.map((it, ii) => (
                      <Command.Item
                        key={it.value}
                        value={`${gi}-${ii}`}
                        title={it.title}
                        className="ui-combo-item"
                        onSelect={() => onPick(it.value)}
                      >
                        {it.icon}
                        <span className="ui-combo-text">
                          <span className="ui-combo-label">{it.label}</span>
                          {it.hint ? <span className="ui-combo-hint">{it.hint}</span> : null}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ) : null,
              )}
            </Command.List>
            {footer ? <div className="ui-combo-footer">{footer}</div> : null}
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}
