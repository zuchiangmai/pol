import { CITY_NOTE_LIMITS } from "@pol/contract/svc/agent";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DemosSnapshot } from "../model.ts";
import type { BotMethod, CityNote } from "../team.ts";
import { SkillDiffPreview } from "./draft-diff-card.tsx";
import type { DemosProps, DemosTranslator } from "./shared.ts";

type Props = { api: NonNullable<DemosProps["work"]>; snap: DemosSnapshot; t: DemosTranslator; cityAgent?: string; close: () => void };
const empty: BotMethod = { slug: "", revision: "", name: "", summary: "", steps: [], learned: false, canRestore: false };

export function BotSkills(props: Props) {
  const {
    api: { botSkills, peekBotSkills, editBotSkill },
    snap,
    cityAgent,
    t,
    close,
  } = props;
  const [showNotes, setShowNotes] = useState(false);
  const bot = cityAgent ?? snap.activeBot.id;
  const cityId = snap.city ?? "",
    owner = snap.me ?? "",
    cityBot = !!cityAgent;
  const [items, setItems] = useState<readonly BotMethod[] | undefined>(() =>
    owner ? peekBotSkills?.({ owner, cityId, cityBot, bot }) : undefined,
  );
  const [draft, setDraft] = useState<BotMethod>();
  const [steps, setSteps] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<"restore" | "delete" | "save">();
  const seq = useRef(0);
  const load = useCallback(async () => {
    const current = ++seq.current;
    const res = await botSkills({ owner, cityId, cityBot, bot }).catch(() => undefined);
    if (current !== seq.current) return;
    if (res?.ok) {
      setItems(res.data.skills);
      setError("");
    } else {
      setError(res?.error.messageKey ?? "Couldn’t reach the assistant. Try again.");
    }
  }, [botSkills, cityId, owner, cityBot, bot]);
  useEffect(() => {
    void load();
  }, [load]);
  function select(skill?: BotMethod) {
    setDraft(skill);
    setError("");
    setSteps(skill?.steps.join("\n") ?? "");
    setAction(undefined);
  }
  const lines = steps
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const valid =
    !!draft?.name.trim() && !!draft.summary.trim() && lines.length > 0 && lines.length <= 8 && lines.every((line) => line.length <= 512);
  const savedItem = draft?.slug ? items?.find((i) => i.slug === draft.slug) : undefined;
  const hasDraftDiff =
    Boolean(savedItem) &&
    (draft?.name.trim() !== savedItem?.name ||
      draft?.summary.trim() !== savedItem?.summary ||
      lines.join("\n") !== savedItem?.steps.join("\n"));
  async function revertNow(target: BotMethod) {
    if (!target.slug || !target.canRestore || busy) return;
    ++seq.current;
    setBusy(true);
    setError("");
    try {
      const res = await editBotSkill({
        owner,
        cityId,
        bot,
        cityBot,
        slug: target.slug,
        revision: target.revision,
        action: "restore",
        confirmed: true,
      });
      if (!res.ok) {
        setError(res.error.messageKey);
        return;
      }
      setItems(res.data.skills);
      select();
    } catch {
      setError("Couldn’t reach the assistant. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!draft || busy || !action) return;
    ++seq.current;
    setBusy(true);
    try {
      const res = await editBotSkill({
        owner,
        cityId,
        bot,
        cityBot,
        slug: draft.slug,
        revision: draft.revision,
        action,
        confirmed: true,
        ...(action === "save" ? { name: draft.name.trim(), summary: draft.summary.trim(), steps: lines } : {}),
      });
      if (!res.ok) {
        setError(res.error.messageKey);
        setAction(undefined);
        return;
      }
      setItems(res.data.skills);
      select();
    } catch {
      setAction(undefined);
      setError("Couldn’t reach the assistant. Try again.");
    } finally {
      setBusy(false);
    }
  }
  if (cityAgent && showNotes) return <BotNotes {...props} cityAgent={cityAgent} close={() => setShowNotes(false)} />;
  return (
    <Sheet
      className="dm-work-sheet"
      open
      title={cityBot ? t("City Assistant Skills") : t("Assistant Skills")}
      closeLabel={t("Close")}
      closable={!busy}
      error={error ? t(error) : ""}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <div className="dm-work">
        <strong dir="auto">{cityBot ? cityAgent : snap.activeBot.name}</strong>
        {draft ? (
          <>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (action) setAction(undefined);
                else {
                  select();
                  void load();
                }
              }}
            >
              {t("Back")}
            </Button>
            <label>
              {t("Name")}
              <input
                disabled={!!action}
                dir="auto"
                maxLength={80}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              {t("When to use it")}
              <textarea
                disabled={!!action}
                dir="auto"
                maxLength={240}
                value={draft.summary}
                onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              />
            </label>
            <label>
              {t("Steps, one per line (up to 8)")}
              <textarea disabled={!!action} dir="auto" rows={5} value={steps} onChange={(e) => setSteps(e.target.value)} />
            </label>
            {savedItem && (hasDraftDiff || draft.canRestore) ? (
              <SkillDiffPreview
                before={savedItem}
                after={{ name: draft.name.trim() || draft.name, summary: draft.summary.trim() || draft.summary, steps: lines }}
                canRevert={draft.canRestore}
                busy={busy}
                onRevert={() => revertNow(savedItem)}
                t={t}
              />
            ) : null}
            {action ? (
              <>
                <p>
                  {action === "save"
                    ? t("Manual edits are protected from automatic changes.")
                    : action === "restore"
                      ? t("Replace this skill with its previous version?")
                      : t("Remove this skill from this assistant?")}
                </p>
                <Button disabled={busy} variant="primary" onClick={() => void commit()}>
                  {t("Confirm")}
                </Button>
              </>
            ) : (
              <div className="dm-work-row">
                <Button variant="primary" disabled={!valid} onClick={() => setAction("save")}>
                  {t("Save")}
                </Button>
                {draft.canRestore && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      const target = items?.find((i) => i.slug === draft.slug) ?? draft;
                      void revertNow(target);
                    }}
                  >
                    {t("Revert")}
                  </Button>
                )}
                {draft.slug && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      select(items?.find((i) => i.slug === draft.slug));
                      setAction("delete");
                    }}
                  >
                    {t("Delete")}
                  </Button>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="dm-work-row">
              <Button variant="primary" disabled={!items} onClick={() => select(empty)}>
                {t("New Skill")}
              </Button>
              {cityAgent && (
                <Button variant="ghost" onClick={() => setShowNotes(true)}>
                  {t("Memory")}
                </Button>
              )}
              <Button variant="ghost" onClick={() => void load()}>
                {t("Refresh")}
              </Button>
            </div>
            {items?.length === 0 && <p>{t("No skills yet.")}</p>}
            {items?.map((item) => (
              <div className="dm-work-item-row" key={item.slug}>
                <button type="button" className="dm-work-item" onClick={() => select(item)}>
                  <div>
                    <strong dir="auto">{item.name}</strong>
                    <p dir="auto">{item.summary}</p>
                  </div>
                  <span>{item.learned ? t("Learned") : t("Protected")}</span>
                </button>
                {item.canRestore ? (
                  <Button variant="ghost" disabled={busy} onClick={() => void revertNow(item)}>
                    {t("Revert")}
                  </Button>
                ) : null}
              </div>
            ))}
          </>
        )}
      </div>
    </Sheet>
  );
}

function BotNotes({
  api: { cityBotNotes, peekCityBotNotes, changeCityBotNote },
  snap,
  cityAgent: bot,
  t,
  close,
}: Props & { cityAgent: string }) {
  const owner = snap.me ?? "",
    cityId = snap.city ?? "";
  const [items, setItems] = useState<readonly CityNote[] | undefined>(() =>
    owner ? peekCityBotNotes?.({ bot, owner, cityId }) : undefined,
  );
  const [draft, select] = useState<CityNote>();
  const [action, setAction] = useState<"save" | "delete">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const result = await cityBotNotes({ bot, owner, cityId }).catch(() => undefined);
    if (result?.ok) {
      setItems(result.data.memories);
      setError("");
    } else {
      setError(result?.error.messageKey ?? "Couldn’t reach the assistant. Try again.");
    }
  }, [bot, owner, cityId, cityBotNotes]);
  useEffect(() => {
    void load();
  }, [load]);
  async function commit() {
    if (!draft || busy || !action) return;
    setBusy(true);
    try {
      const result = await changeCityBotNote({
        owner,
        cityId,
        bot,
        confirmed: true,
        action,
        ...(draft.id ? { id: draft.id, expectedUpdatedAt: draft.updatedAt } : {}),
        ...(action === "save" ? { topic: draft.topic.trim(), text: draft.text.trim() } : {}),
      }).catch(() => undefined);
      setAction(undefined);
      if (!result?.ok) {
        setError(result?.error.messageKey ?? "Couldn’t reach the assistant. Try again.");
        return;
      }
      select(undefined);
      await load();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      className="dm-work-sheet"
      open
      title={t("Memory")}
      closeLabel={t("Close")}
      onOpenChange={(v) => {
        if (!v) close();
      }}
      closable={!busy}
      error={error ? t(error) : ""}
    >
      <div className="dm-work">
        <strong dir="auto">{bot}</strong>
        <p>{t("Use public information only. This assistant can refer to its six latest active notes.")}</p>
        <div className="dm-work-row">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (action) setAction(undefined);
              else if (draft) {
                select(undefined);
                void load();
              } else close();
            }}
          >
            {t("Back")}
          </Button>
          {!draft && (
            <Button variant="primary" disabled={!items} onClick={() => select({ id: "", topic: "", text: "", updatedAt: 0 })}>
              {t("Add Memory")}
            </Button>
          )}
        </div>
        {draft ? (
          <>
            <label>
              {t("Topic")}
              <input
                dir="auto"
                maxLength={CITY_NOTE_LIMITS.topic}
                disabled={!!action}
                value={draft.topic}
                onChange={(e) => select({ ...draft, topic: e.target.value })}
              />
            </label>
            <label>
              {t("Memory")}
              <textarea
                dir="auto"
                rows={5}
                maxLength={CITY_NOTE_LIMITS.text}
                disabled={!!action}
                value={draft.text}
                onChange={(e) => select({ ...draft, text: e.target.value })}
              />
            </label>
            {action ? (
              <Button variant="primary" disabled={busy} onClick={() => void commit()}>
                {action === "delete" ? t("Confirm Deletion") : t("Confirm")}
              </Button>
            ) : (
              <div className="dm-work-row">
                <Button variant="primary" disabled={!draft.topic.trim() || !draft.text.trim()} onClick={() => setAction("save")}>
                  {t("Save Memory")}
                </Button>
                {draft.id && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      select(items?.find((item) => item.id === draft.id));
                      setAction("delete");
                    }}
                  >
                    {t("Delete")}
                  </Button>
                )}
              </div>
            )}
          </>
        ) : (
          items?.map((note) => (
            <button type="button" key={note.id} className="dm-work-item" onClick={() => select(note)}>
              <div>
                <strong dir="auto">{note.topic}</strong>
                <p dir="auto">{note.text}</p>
              </div>
            </button>
          ))
        )}
      </div>
    </Sheet>
  );
}
