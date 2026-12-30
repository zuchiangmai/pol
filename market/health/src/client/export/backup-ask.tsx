import { domain } from "@pol/locale/words";
import { useEffect, useRef, useState } from "react";
import { localToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { useOnce } from "../once.ts";
import { Confirm } from "../parts.tsx";
import { type Due, dueOf, tallyOf } from "./backup-reminder.ts";

const t = domain("health");

export function BackupAsk({
  deps,
  ready,
  toBackup,
  onOpen,
}: {
  deps: Deps;
  ready: boolean;
  toBackup: () => void;
  onOpen?: (open: boolean) => void;
}) {
  const [due, setDue] = useState<Due | null>(null);
  const asked = useRef(false);
  const tell = useRef(onOpen);
  tell.current = onOpen;
  const open = !!due;
  useEffect(() => tell.current?.(open), [open]);
  const once = useOnce(deps.db);
  useEffect(() => {
    if (!ready) return setDue(null);
    let live = true;
    const check = () => {
      if (asked.current || !deps.visible()) return;
      const read = once(localToday(deps.now()));
      if (!read) return;
      Promise.all([deps.backups.read(), deps.db.rpc.sources()]).then(
        ([note, list]) => {
          if (!live || asked.current) return;
          read();
          const d = dueOf(note, tallyOf(list), deps.now());
          if (!d) return;
          asked.current = true;
          void deps.backups.asked(deps.now()).catch(() => {});
          setDue(d);
        },
        () => {},
      );
    };
    check();
    const off = deps.onVisible(check);
    return () => {
      live = false;
      off();
    };
  }, [deps, ready, once]);
  return (
    <Confirm
      open={!!due}
      onOpenChange={(open) => {
        if (!open) setDue(null);
      }}
      title={t("Back up your data")}
      description={
        due
          ? due.never
            ? t(
                "You haven’t backed up yet, and data has been added {n, plural, one {# time} other {# times}} so far. Your data is lost if the browser’s cache is cleared, so back it up now.",
                { n: due.added },
              )
            : t(
                "It’s been {days, plural, one {# day} other {# days}} since your last backup, and data has been added {n, plural, one {# time} other {# times}} since. Your data is stored only in this browser, so back it up now.",
                { days: due.days, n: due.added },
              )
          : ""
      }
      cancelLabel={t("Later")}
      actionLabel={t("Back Up Now")}
      onAction={() => {
        setDue(null);
        toBackup();
      }}
    />
  );
}
