import type { MaterialChannel } from "@pol/app-kit";
import { Combobox } from "@pol/ui-kit/combobox";
import { CalendarDays } from "lucide-react";
import { useState } from "react";
import type { PostTranslate } from "./loupe.tsx";

export function LinkEvent({
  events,
  disabled,
  onPick,
  t,
}: {
  readonly events: readonly MaterialChannel[];
  readonly disabled: boolean;
  readonly onPick: (event: string) => void;
  readonly t: PostTranslate;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  if (!events.some((e) => e.public !== false)) return null;
  const label = t("Link Event");
  const needle = query.trim().toLowerCase();
  const show = (value: boolean) => {
    setOpen(value);
    if (!value) setQuery("");
  };
  const items = open
    ? events
        .filter((e) => e.public !== false && e.title.toLowerCase().includes(needle))
        .slice(0, 50)
        .map((e) => ({
          value: e.id,
          label: e.title,
          hint: new Date(e.at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }),
        }))
    : [];
  return (
    <Combobox
      open={open}
      onOpenChange={show}
      label={label}
      trigger={
        <button type="button" disabled={disabled} className="ps-meta-chip ps-link-event">
          <CalendarDays size={14} aria-hidden />
          {label}
        </button>
      }
      text={query}
      placeholder={t("Search events")}
      onTextChange={setQuery}
      groups={[{ items }]}
      onPick={(id) => {
        if (!disabled) onPick(id);
        show(false);
      }}
    />
  );
}
