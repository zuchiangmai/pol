import { Command } from "cmdk";
import { type ReactNode, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import type { Tone } from "./tone.ts";
import "@pol/ui-theme/tokens.css";
import "./combobox.css";

const ROOM = 340;

export type ComboboxItem = { value: string; label: ReactNode; hint?: ReactNode; icon?: ReactNode; title?: string };
export type ComboboxGroup = { heading?: string; items: ComboboxItem[] };

export type ComboboxProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  label: string;
  placeholder?: string | undefined;
  maxLength?: number;
  text: string;
  onTextChange: (text: string) => void;
  groups: ComboboxGroup[];
  onPick: (value: string) => void;
  onEnter?: (text: string) => void;
  footer?: ReactNode;
  panel?: ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
  /** A palette laid over the open list. */
  tone?: Tone | undefined;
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
  tone,
}: ComboboxProps) {
  const [lit, setLit] = useState("");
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
      <PopoverContent
        tone={tone}
        className={className ? `ui-combo ${className}` : "ui-combo"}
        side="bottom"
        align={align}
        aria-label={label}
      >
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
                else if (e.key === "Escape") show(false);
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
