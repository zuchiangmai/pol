import { domain } from "@pol/locale/words";
import { useEffect, useRef, useState } from "react";
import { type Due, dueOf, tallyOf } from "./backup-reminder.ts";
import type { Deps } from "./deps.ts";
import { Confirm } from "./parts.tsx";

const t = domain("health");

/**
 * Asks the person to back up when it is due: checked when the board is shown with the database ready and each time the
 * page comes back to the foreground, shown at most once while the page stays open. 「去备份」 goes to 「更多」 with 「备份与换设备」 flashing;
 * 「稍后」 or closing it keeps it away for a day.
 */
export function BackupAsk({ deps, ready, toBackup }: { deps: Deps; ready: boolean; toBackup: () => void }) {
  const [due, setDue] = useState<Due | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    const check = () => {
      if (asked.current || !deps.visible()) return;
      Promise.all([deps.backups.read(), deps.db.rpc.sources()]).then(
        ([note, list]) => {
          if (!live || asked.current) return;
          const d = dueOf(note, tallyOf(list), deps.now());
          if (!d) return;
          asked.current = true;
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
  }, [deps, ready]);
  const chose = useRef(false);
  return (
    <Confirm
      open={!!due}
      onOpenChange={(open) => {
        if (open) return;
        if (!chose.current) void deps.backups.later(deps.now()).catch(() => {});
        chose.current = false;
        setDue(null);
      }}
      title={t("Back up your data")}
      description={
        due
          ? due.never
            ? t(
                "You haven’t backed up in the {days, plural, one {# day} other {# days}} since your first record, and {n, plural, one {# record was} other {# records were}} added. Your data is only on this device, so back it up now.",
                { days: due.days, n: due.added },
              )
            : t(
                "It’s been {days, plural, one {# day} other {# days}} since your last backup, and {n, plural, one {# record was} other {# records were}} added since. Your data is only on this device, so back it up now.",
                { days: due.days, n: due.added },
              )
          : ""
      }
      cancelLabel={t("Later")}
      actionLabel={t("Back Up Now")}
      onAction={() => {
        chose.current = true;
        setDue(null);
        toBackup();
      }}
    />
  );
}
