import { type ReactNode, useEffect, useState } from "react";
import { type DemosMemoryItem, type DemosSnapshot, SHARED_MEMORY_BOT } from "../model.ts";
import type { BotMethod } from "../team.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import { type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";

interface BotKnowledgeProps {
  readonly snap: DemosSnapshot;
  readonly locked: boolean;
  readonly work?: DemosFace["work"] | undefined;
  readonly memories?: DemosFace["memories"] | undefined;
  readonly deleteMemory: DemosFace["deleteMemory"];
  readonly botSkillsOpen?: boolean | undefined;
  readonly onOpenBotSkills?: (() => void) | undefined;
  readonly onEditProfile: () => void;
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

function isLongMemoryText(text: string): boolean {
  return text.length > 180 || text.includes("\n");
}

function MemoryCardsSection({
  sectionId,
  title,
  emptyLabel,
  targetBot,
  items,
  locked,
  confirmingKey,
  deletingKey,
  expandedKeys,
  onToggleExpand,
  onRequestConfirm,
  onCancelConfirm,
  onConfirmRemove,
  t,
}: {
  readonly sectionId: "rules" | "about-you";
  readonly title: string;
  readonly emptyLabel: string;
  readonly targetBot: string;
  readonly items: readonly DemosMemoryItem[];
  readonly locked: boolean;
  readonly confirmingKey: string | null;
  readonly deletingKey: string | null;
  readonly expandedKeys: ReadonlySet<string>;
  readonly onToggleExpand: (key: string) => void;
  readonly onRequestConfirm: (key: string) => void;
  readonly onCancelConfirm: () => void;
  readonly onConfirmRemove: (item: DemosMemoryItem, bot: string) => void;
  readonly t: DemosTranslator;
}): ReactNode {
  return (
    <section className="dm-knowledge-section" data-knowledge-section={sectionId}>
      <div className="dm-manage-head">
        <h2>{title}</h2>
      </div>
      <div className="dm-knowledge-card">
        {items.length > 0 ? (
          items.map((item) => {
            const rowKey = `${targetBot}:${item.id}`;
            const long = isLongMemoryText(item.text);
            const expanded = expandedKeys.has(rowKey);
            const confirming = confirmingKey === rowKey;
            const deleting = deletingKey === rowKey;
            const topic = item.topic.trim();
            return (
              <div key={item.id} className="dm-knowledge-memory-row" data-memory-id={item.id} data-memory-bot={targetBot}>
                <div className="dm-knowledge-memory-main">
                  {topic && topic !== "General" ? (
                    <span className="dm-knowledge-topic" dir="auto">
                      {topic}
                    </span>
                  ) : null}
                  <p className="dm-knowledge-text" data-clamped={long && !expanded ? "true" : undefined} dir="auto">
                    {item.text}
                  </p>
                  {long ? (
                    <button type="button" className="dm-knowledge-toggle" onClick={() => onToggleExpand(rowKey)}>
                      {expanded ? t("Less") : t("More")}
                    </button>
                  ) : null}
                </div>
                <div className="dm-knowledge-actions">
                  {confirming ? (
                    <div className="dm-knowledge-confirm">
                      <button
                        type="button"
                        className="dm-knowledge-confirm-btn"
                        disabled={locked || deleting}
                        onClick={() => onConfirmRemove(item, targetBot)}
                      >
                        {t("Confirm")}
                      </button>
                      <button type="button" className="dm-knowledge-cancel-btn" disabled={deleting} onClick={onCancelConfirm}>
                        {t("Cancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="dm-knowledge-remove"
                      disabled={locked || deleting}
                      onClick={() => onRequestConfirm(rowKey)}
                    >
                      {t("Remove")}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        ) : (
          <p className="dm-knowledge-empty">{emptyLabel}</p>
        )}
      </div>
    </section>
  );
}

export function BotKnowledge({
  snap,
  locked,
  work,
  memories,
  deleteMemory,
  botSkillsOpen,
  onOpenBotSkills,
  onEditProfile,
  toast,
  t,
}: BotKnowledgeProps): ReactNode {
  const owner = snap.me ?? "";
  const cityId = snap.city ?? "";
  const botId = snap.activeBot.id;
  const canReadSkills = Boolean(work && owner && cityId && snap.canManageCity && !snap.cityClosed);
  const [skills, setSkills] = useState<readonly BotMethod[] | undefined>(() =>
    canReadSkills ? work?.peekBotSkills?.({ owner, cityId, cityBot: false, bot: botId }) : undefined,
  );
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!memories || snap.cityClosed) return;
    void memories({ bot: botId }).catch(() => undefined);
    void memories({ bot: SHARED_MEMORY_BOT }).catch(() => undefined);
  }, [memories, botId, snap.cityClosed]);

  useEffect(() => {
    if (!canReadSkills || !work) {
      setSkills(undefined);
      return;
    }
    const cached = work.peekBotSkills?.({ owner, cityId, cityBot: false, bot: botId });
    if (cached) setSkills(cached);
    if (botSkillsOpen) return;
    let live = true;
    void work
      .botSkills({ owner, cityId, cityBot: false, bot: botId })
      .then((res) => {
        if (live && res.ok) setSkills(res.data.skills);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canReadSkills, work, owner, cityId, botId, botSkillsOpen]);

  const botRules = snap.memories.filter((item) => item.bot === botId);
  const sharedItems = snap.sharedMemories ?? [];
  const profileText = snap.activeBot.prompt.trim();

  const toggleExpand = (key: string): void => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleConfirmRemove = async (item: DemosMemoryItem, targetBot: string): Promise<void> => {
    const rowKey = `${targetBot}:${item.id}`;
    if (deletingKey === rowKey) return;
    setDeletingKey(rowKey);
    try {
      const res = await deleteMemory({ id: item.id, bot: targetBot });
      if (!res.ok) {
        toast(outcomeErrorMessage(res, t("Couldn’t remove memory. Try again.")), true);
      }
    } catch {
      toast(t("Couldn’t remove memory. Try again."), true);
    } finally {
      setDeletingKey((cur) => (cur === rowKey ? null : cur));
      setConfirmingKey((cur) => (cur === rowKey ? null : cur));
    }
  };

  return (
    <div
      className="dm-bot-knowledge"
      role="tabpanel"
      aria-label={t("Knowledge")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && confirmingKey !== null && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          event.stopPropagation();
          setConfirmingKey(null);
        }
      }}
    >
      <section className="dm-knowledge-section" data-knowledge-section="skills">
        <div className="dm-manage-head">
          <h2>{t("Skills")}</h2>
          {onOpenBotSkills ? (
            <button type="button" disabled={locked} onClick={onOpenBotSkills}>
              {t("Manage")}
            </button>
          ) : null}
        </div>
        <div className="dm-knowledge-card">
          {skills && skills.length > 0 ? (
            skills.map((skill) =>
              onOpenBotSkills ? (
                <button key={skill.slug} type="button" className="dm-knowledge-skill-row" disabled={locked} onClick={onOpenBotSkills}>
                  <span className="dm-knowledge-skill-copy">
                    <span className="dm-knowledge-skill-name" dir="auto">
                      {skill.name}
                    </span>
                    {skill.summary ? (
                      <span className="dm-knowledge-skill-summary" dir="auto">
                        {skill.summary}
                      </span>
                    ) : null}
                  </span>
                  <span className="dm-knowledge-chev" aria-hidden="true">
                    <DrawerIcon icon="chevron" />
                  </span>
                </button>
              ) : (
                <div key={skill.slug} className="dm-knowledge-skill-row">
                  <span className="dm-knowledge-skill-copy">
                    <span className="dm-knowledge-skill-name" dir="auto">
                      {skill.name}
                    </span>
                    {skill.summary ? (
                      <span className="dm-knowledge-skill-summary" dir="auto">
                        {skill.summary}
                      </span>
                    ) : null}
                  </span>
                </div>
              ),
            )
          ) : (
            <p className="dm-knowledge-empty">{t("No skills yet.")}</p>
          )}
        </div>
      </section>

      <section className="dm-knowledge-section" data-knowledge-section="profile">
        <div className="dm-manage-head">
          <h2>{t("Profile")}</h2>
        </div>
        <button type="button" className="dm-knowledge-profile" disabled={locked} onClick={onEditProfile}>
          {profileText ? (
            <span className="dm-knowledge-profile-text" dir="auto">
              {profileText}
            </span>
          ) : (
            <span className="dm-knowledge-empty-inline">{t("No instructions yet.")}</span>
          )}
          <span className="dm-knowledge-chev" aria-hidden="true">
            <DrawerIcon icon="chevron" />
          </span>
        </button>
      </section>

      <MemoryCardsSection
        sectionId="rules"
        title={t("Rules")}
        emptyLabel={t("No rules yet.")}
        targetBot={botId}
        items={botRules}
        locked={locked}
        confirmingKey={confirmingKey}
        deletingKey={deletingKey}
        expandedKeys={expandedKeys}
        onToggleExpand={toggleExpand}
        onRequestConfirm={setConfirmingKey}
        onCancelConfirm={() => setConfirmingKey(null)}
        onConfirmRemove={(item, bot) => void handleConfirmRemove(item, bot)}
        t={t}
      />

      <MemoryCardsSection
        sectionId="about-you"
        title={t("About You")}
        emptyLabel={t("Nothing shared yet.")}
        targetBot={SHARED_MEMORY_BOT}
        items={sharedItems}
        locked={locked}
        confirmingKey={confirmingKey}
        deletingKey={deletingKey}
        expandedKeys={expandedKeys}
        onToggleExpand={toggleExpand}
        onRequestConfirm={setConfirmingKey}
        onCancelConfirm={() => setConfirmingKey(null)}
        onConfirmRemove={(item, bot) => void handleConfirmRemove(item, bot)}
        t={t}
      />
    </div>
  );
}
