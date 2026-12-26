import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useState } from "react";
import { BoneRows, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { ChatSession } from "../lib/health/db/chat.ts";
import { Confirm, Failed } from "../parts.tsx";

const t = domain("health");

export function SessionList({
  deps,
  db,
  go,
  erased,
}: {
  deps: Deps;
  db: boolean;
  go: (sid: string | null) => void;
  erased: (sessions: readonly string[]) => void;
}) {
  const [list, setList] = useState<ChatSession[] | "failed" | null>(null);
  const [drop, setDrop] = useState<ChatSession | null>(null);
  const [wipe, setWipe] = useState(0);
  const load = useCallback(() => void deps.db.rpc.chatSessions().then(setList, () => setList("failed")), [deps]);
  useEffect(() => {
    if (db) load();
  }, [db, load]);
  const undeleted = () => {
    deps.shell.toast(t("Couldn’t delete. Try again, and reload the page if it keeps failing."), true);
    load();
  };
  if (!list)
    return (
      <Placeholder title={t("Opening…")}>
        <BoneRows n={4} h={60} />
      </Placeholder>
    );
  if (list === "failed") return <Failed title={t("Couldn’t open. Try again, and reload the page if it keeps failing.")} retry={load} />;
  return (
    <>
      {list.length ? (
        <ul className="h-chat-list">
          {list.map((s) => (
            <li key={s.session_uid}>
              <button type="button" className="h-chat-item" onClick={() => go(s.session_uid)}>
                <span>{s.title || t("(Untitled)")}</span>
                <small>{t("{n} messages", { n: s.count })}</small>
              </button>
              <Button variant="ghost" onClick={() => setDrop(s)} aria-label={t("Delete “{title}”", { title: s.title || t("(Untitled)") })}>
                {t("Delete")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="h-help">{t("No conversations yet")}</p>
      )}
      {list.length ? (
        <Button
          variant="ghost"
          className="h-chat-wipe"
          onClick={() =>
            void deps.db.rpc.chatSessions().then((now) => {
              setList(now);
              setWipe(now.length);
            }, load)
          }
        >
          {t("Delete all conversations")}
        </Button>
      ) : null}
      <Confirm
        open={wipe > 0}
        onOpenChange={(o) => !o && setWipe(0)}
        title={t("{n, plural, one {Delete the only conversation?} other {Delete all # conversations?}}", { n: wipe || 1 })}
        description={t("Every conversation on this device is deleted, and on the other devices once they sync. It can't be undone.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete all")}
        danger
        onAction={() => {
          setWipe(0);
          void deps.db.rpc
            .chatSessions()
            .then(async (now) => {
              deps.chat.stop();
              for (const s of now) deps.chat.drop(s.session_uid);
              await deps.db.rpc.chatEraseAll();
              erased(now.map((s) => s.session_uid));
              load();
            })
            .catch(undeleted);
        }}
      />
      <Confirm
        open={!!drop}
        onOpenChange={(o) => !o && setDrop(null)}
        title={t("Delete this conversation?")}
        description={t("The conversation is deleted from this device and the other devices it syncs with. It can't be undone.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete")}
        danger
        onAction={() => {
          const s = drop;
          setDrop(null);
          if (!s) return;
          deps.chat.drop(s.session_uid);
          void deps.db.rpc.chatErase({ session: s.session_uid }).then(() => {
            erased([s.session_uid]);
            load();
          }, undeleted);
        }}
      />
    </>
  );
}
