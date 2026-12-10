import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { UserPlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { SHORT_ID, shortlist, twins } from "../guests.ts";
import type { PageProps } from "./event.tsx";
import { handleOf, hostPicks, isAccountHost } from "./kit.ts";
import { isHost } from "./lib/ev.ts";
import { Mark } from "./parts.tsx";

type Props = Pick<PageProps, "k" | "e" | "run">;

export function HostList({ k, e, run }: Props): ReactNode {
  const { t } = k;
  const hosts = e.hosts;
  const byReviewer = k.city?.reviewer === true;
  const canEdit = (isHost(e, k.me) || byReviewer) && k.closed === undefined;
  const accountCount = hosts.filter(isAccountHost).length;
  const [adding, setAdding] = useState(false);
  const set = (list: readonly string[]): (() => void) => run(() => k.a.setHosts(e.id, list));
  return (
    <section className="ev-hosts">
      <div className="ev-hosts-head">
        <h3 className="ev-panel-h">{t("Hosts")}</h3>
        {canEdit ? (
          <Button variant="ghost" onClick={() => setAdding(true)}>
            <UserPlus aria-hidden />
            {t("Add Host")}
          </Button>
        ) : null}
      </div>
      <ul className="plain ev-hosts-list">
        {hosts.map((who) => {
          const handle = isAccountHost(who) ? handleOf(k, who) : undefined;
          const removable = canEdit && (byReviewer ? hosts.length > 1 : !(isAccountHost(who) && accountCount <= 1));
          const addr = isAccountHost(who) ? (handle ? `/@${handle}` : `/@${who}`) : "";
          return (
            <li key={who}>
              {addr ? (
                <a className="ev-host-who ev-who-link" href={addr}>
                  <Mark who={who} size={28} />
                  <span className="ev-host-n">{k.nameOf(who)}</span>
                  {handle ? <span className="ev-handle">@{handle}</span> : null}
                </a>
              ) : (
                <span className="ev-host-who">
                  <Mark who={who} size={28} />
                  <span className="ev-host-n">{k.nameOf(who)}</span>
                </span>
              )}
              {removable ? (
                <Button
                  variant="ghost"
                  aria-label={t("Remove {name}", { name: k.nameOf(who) })}
                  onClick={set(hosts.filter((x) => x !== who))}
                >
                  {t("Remove", { $ctx: "Button: stop this person from hosting this event" })}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canEdit ? (
        <Sheet tone="warm" open={adding} onOpenChange={setAdding} title={t("Add Host")} closeLabel={t("Close")} className="ev-sheet">
          <AddHosts k={k} e={e} add={(who) => set([...hosts, who])} done={() => setAdding(false)} />
        </Sheet>
      ) : null}
    </section>
  );
}

function AddHosts({
  k,
  e,
  add,
  done,
}: Pick<Props, "k" | "e"> & { readonly add: (who: string) => () => void; readonly done: () => void }): ReactNode {
  const { t } = k;
  const [q, setQ] = useState("");
  const trimmed = q.trim();
  const want = trimmed.toLowerCase();
  const { list: people, more } = shortlist(
    hostPicks(k, e).filter((who) => !e.hosts.includes(who)),
    { want, nameOf: (who) => k.nameOf(who), handleOf: (who) => handleOf(k, who) },
  );
  const same = twins(people, (who) => k.nameOf(who));
  const customCandidate = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  const exactPerson = people.find(
    (who) =>
      who.toLowerCase() === customCandidate.toLowerCase() ||
      k.nameOf(who).toLowerCase() === customCandidate.toLowerCase() ||
      (handleOf(k, who)?.toLowerCase() ?? "") === customCandidate.toLowerCase(),
  );
  const canAddCustom =
    customCandidate !== "" &&
    exactPerson === undefined &&
    !e.hosts.some(
      (h) =>
        h.toLowerCase() === customCandidate.toLowerCase() ||
        k.nameOf(h).toLowerCase() === customCandidate.toLowerCase() ||
        (handleOf(k, h)?.toLowerCase() ?? "") === customCandidate.toLowerCase(),
    );

  const addCustom = (): void => {
    if (!canAddCustom) return;
    add(customCandidate)();
    setQ("");
  };

  return (
    <>
      <input
        className="ev-sheet-in"
        type="search"
        value={q}
        placeholder={t("Search by name or @handle, or enter a name")}
        aria-label={t("Search by name or account")}
        autoComplete="off"
        onChange={(x) => setQ(x.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") {
            if (exactPerson !== undefined) {
              ev.preventDefault();
              add(exactPerson)();
              setQ("");
            } else if (canAddCustom && people.length === 0) {
              ev.preventDefault();
              addCustom();
            }
          }
        }}
      />
      <ul className="ev-crew">
        {people.map((who) => {
          const handle = handleOf(k, who);
          return (
            <li key={who}>
              <span className="ev-crew-who">
                <Mark who={who} size={24} />
                {k.nameOf(who)}
                {handle ? (
                  <span className="ev-handle">@{handle}</span>
                ) : same.has(who) ? (
                  <span className="ev-id">{who.slice(0, SHORT_ID)}</span>
                ) : null}
              </span>
              <Button variant="primary" aria-label={t("Add {name}", { name: k.nameOf(who) })} onClick={add(who)}>
                {t("Add", { $ctx: "Button: add this person as a host of this event" })}
              </Button>
            </li>
          );
        })}
        {canAddCustom ? (
          <li>
            <span className="ev-crew-who">
              <Mark who={customCandidate} size={24} />
              {t("Add “{name}”", { name: customCandidate })}
            </span>
            <Button variant="secondary" onClick={addCustom}>
              {t("Add", { $ctx: "Button: add this person as a host of this event" })}
            </Button>
          </li>
        ) : null}
        {!people.length && !canAddCustom ? (
          <li>
            <span className="ev-sheet-meta">{want ? t("No results") : t("No one to choose")}</span>
          </li>
        ) : null}
        {more ? (
          <li className="ev-more">
            <span className="ev-sheet-meta">{t("Keep typing a name to find more.")}</span>
          </li>
        ) : null}
      </ul>
      <div className="ev-sheet-acts">
        <Button variant="ghost" onClick={done}>
          {t("Done")}
        </Button>
      </div>
    </>
  );
}
