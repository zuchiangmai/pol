import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useState } from "react";
import type { PersonalDeskState } from "../personal-desk.ts";
import type { MemoryEntry } from "../personal-memory.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";

type MemoryFace = Pick<
  DemosFace,
  | "personalRemember"
  | "personalForget"
  | "personalResolve"
  | "personalRecall"
  | "personalTurn"
  | "personalAsk"
  | "personalConfirm"
  | "personalReminders"
>;

const TURN_CATEGORIES = ["general", "writing", "events"] as const;

function categoryLabel(category: string, t: DemosTranslator): string {
  if (category === "general") return t("General");
  if (category === "writing") return t("Writing");
  if (category === "events") return t("Events");
  if (category === "personal-sensitive") return t("Private");
  return category;
}

function Chip({
  entry,
  onRemove,
  label,
}: {
  readonly entry: MemoryEntry;
  readonly onRemove: () => void;
  readonly label: string;
}): ReactNode {
  return (
    <li className="dm-memory-chip" data-category={entry.category}>
      <span dir="auto">{entry.text}</span>
      <button type="button" aria-label={label} onClick={onRemove}>
        ×
      </button>
    </li>
  );
}

export function PersonalPane({
  desk,
  face,
  locked,
  t,
}: {
  readonly desk: PersonalDeskState;
  readonly face: MemoryFace;
  readonly locked: boolean;
  readonly t: DemosTranslator;
}): ReactNode {
  const [ask, setAsk] = useState("");
  const [draft, setDraft] = useState("");
  const [shelf, setShelf] = useState<"profile" | "note">("profile");
  const [category, setCategory] = useState("general");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly MemoryEntry[]>([]);
  const { personalReminders, personalRecall } = face;
  useEffect(() => {
    void personalReminders({ sync: true });
  }, [personalReminders]);
  useEffect(() => {
    if (!query.trim()) {
      setHits([]);
      return;
    }
    let live = true;
    void personalRecall({ query }).then((res) => {
      if (live && res.ok) setHits(res.data.hits.map((hit) => hit.note));
    });
    return () => {
      live = false;
    };
  }, [query, personalRecall]);

  const removed = desk.profile.filter((entry) => desk.removed.includes(entry.id));
  const busy = locked || desk.busy;
  const send = async () => {
    const text = ask.trim();
    if (!text) return;
    const res = await face.personalAsk({ text });
    if (res.ok) setAsk("");
  };
  const remember = async () => {
    const text = draft.trim();
    if (!text) return;
    const res = await face.personalRemember({ shelf, category, text });
    if (res.ok) setDraft("");
  };

  return (
    <main className="dm-desk dm-memory">
      <p className="dm-desk-banner" role="note">
        {t("Your memory is encrypted on your devices. The city uses what you attach for one message and keeps none of it.")}
      </p>
      {desk.error ? <p role="alert">{desk.error}</p> : null}
      {desk.reminders.length > 0 ? (
        <section aria-label={t("Reminders")} className="dm-memory-reminders">
          <h2>{t("Reminders")}</h2>
          <ul>
            {desk.reminders.map((reminder) => (
              <li key={reminder.id} dir="auto">
                {reminder.title}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label={t("Ask your assistant")} className="dm-memory-ask">
        <div className="dm-desk-toggle" role="tablist" aria-label={t("Kind of task")}>
          {TURN_CATEGORIES.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={desk.category === value}
              data-active={desk.category === value || undefined}
              onClick={() => void face.personalTurn({ category: value })}
            >
              {categoryLabel(value, t)}
            </button>
          ))}
        </div>
        <p className="dm-memory-carry">
          {desk.attached.length + desk.attachedNotes.length > 0
            ? t("This message carries:")
            : t("This message carries nothing from your memory.")}
        </p>
        <ul className="dm-memory-chips" aria-label={t("Attached to this message")}>
          {desk.attached.map((entry) => (
            <Chip key={entry.id} entry={entry} label={t("Leave out")} onRemove={() => void face.personalTurn({ detach: entry.id })} />
          ))}
          {desk.attachedNotes.map((entry) => (
            <Chip key={entry.id} entry={entry} label={t("Leave out")} onRemove={() => void face.personalTurn({ dropNote: entry.id })} />
          ))}
        </ul>
        {removed.length > 0 ? (
          <ul className="dm-memory-removed">
            {removed.map((entry) => (
              <li key={entry.id}>
                <span dir="auto">{entry.text}</span>
                <Button type="button" variant="ghost" onClick={() => void face.personalTurn({ restore: entry.id })}>
                  {t("Put back")}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <textarea
          className="dm-memory-input"
          value={ask}
          dir="auto"
          aria-label={t("Ask your assistant")}
          placeholder={t("Ask your assistant")}
          onChange={(e) => setAsk(e.currentTarget.value)}
        />
        <Button type="button" variant="primary" disabled={busy || !ask.trim()} onClick={() => void send()}>
          {t("Send")}
        </Button>
        {desk.view ? (
          <article className="dm-desk-card" aria-live="polite">
            {desk.view.text ? <p dir="auto">{desk.view.text}</p> : null}
            {desk.view.error ? <p role="alert">{desk.view.error}</p> : null}
            {desk.view.pending ? (
              <div className="dm-desk-actions">
                <Button
                  type="button"
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void face.personalConfirm({ job: desk.view?.job ?? "", callId: desk.view?.pending?.callId ?? "", allow: true })
                  }
                >
                  {t("Confirm")}
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void face.personalConfirm({ job: desk.view?.job ?? "", callId: desk.view?.pending?.callId ?? "", allow: false })
                  }
                >
                  {t("Decline")}
                </Button>
              </div>
            ) : null}
          </article>
        ) : null}
      </section>

      <section aria-label={t("Profile")} className="dm-memory-profile">
        <h2>
          {t("Profile")} <span>{t("{used} of {limit} characters", { used: desk.hotChars, limit: desk.hotLimit })}</span>
        </h2>
        {desk.conflicts.map((copy) => {
          const current = [...desk.profile, ...desk.notes].find((entry) => entry.id === copy.id);
          return (
            <fieldset key={`${copy.id}:${copy.edit}`} className="dm-memory-conflict">
              <legend>{t("Changed on two devices. Keep which?")}</legend>
              {current ? (
                <Button type="button" onClick={() => void face.personalResolve({ id: copy.id, keep: current.edit })}>
                  {current.text}
                </Button>
              ) : null}
              <Button type="button" onClick={() => void face.personalResolve({ id: copy.id, keep: copy.edit })}>
                {copy.text}
              </Button>
            </fieldset>
          );
        })}
        <ul>
          {desk.profile.map((entry) => (
            <li key={entry.id} data-category={entry.category}>
              <span className="dm-memory-tag">{categoryLabel(entry.category, t)}</span>
              <span dir="auto">{entry.text}</span>
              {!entry.autoAttach ? <span className="dm-memory-tag">{t("Never attached")}</span> : null}
              <Button type="button" variant="ghost" onClick={() => void face.personalForget({ id: entry.id })}>
                {t("Delete")}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t("Notes")} className="dm-memory-notes">
        <h2>{t("Notes")}</h2>
        <input
          type="search"
          value={query}
          dir="auto"
          aria-label={t("Search your notes")}
          placeholder={t("Search your notes")}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <ul>
          {(query.trim() ? hits : desk.notes.slice(0, 20)).map((note) => (
            <li key={note.id}>
              <span dir="auto">{note.text}</span>
              <Button
                type="button"
                variant="ghost"
                disabled={desk.attachedNotes.some((n) => n.id === note.id)}
                onClick={() => void face.personalTurn({ attachNote: note.id })}
              >
                {t("Attach")}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t("Remember something")} className="dm-memory-add">
        <select aria-label={t("Where")} value={shelf} onChange={(e) => setShelf(e.currentTarget.value === "note" ? "note" : "profile")}>
          <option value="profile">{t("Profile")}</option>
          <option value="note">{t("Notes")}</option>
        </select>
        <select aria-label={t("Category")} value={category} onChange={(e) => setCategory(e.currentTarget.value)}>
          {[...TURN_CATEGORIES, "personal-sensitive"].map((value) => (
            <option key={value} value={value}>
              {categoryLabel(value, t)}
            </option>
          ))}
        </select>
        <textarea
          className="dm-memory-input"
          value={draft}
          dir="auto"
          aria-label={t("Remember something")}
          placeholder={t("Remember something")}
          onChange={(e) => setDraft(e.currentTarget.value)}
        />
        <Button type="button" disabled={!draft.trim()} onClick={() => void remember()}>
          {t("Save")}
        </Button>
      </section>
    </main>
  );
}
