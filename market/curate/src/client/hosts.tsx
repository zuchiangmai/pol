import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Mark } from "./icons.tsx";
import { handleOf, hostCandidates, isAccountHost, type Kit } from "./kit.ts";

export function Hosts({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  const { t } = k;
  const hosts = e.hosts;
  const accountCount = hosts.filter(isAccountHost).length;
  const [adding, setAdding] = useState(false);
  const set = (list: readonly string[]): (() => Promise<void>) => k.run(() => k.a.setHosts(e, list));
  return (
    <div className="cu-hosts">
      <ul className="plain">
        {hosts.map((who) => {
          const handle = isAccountHost(who) ? handleOf(k, who) : undefined;
          const removable = !k.closed && (isAccountHost(who) ? accountCount > 1 : hosts.length > 1);
          const addr = isAccountHost(who) ? (handle ? `/@${handle}` : `/@${who}`) : "";
          return (
            <li key={who} className="cu-inline">
              <Mark id={who} size={20} />
              {addr ? (
                <a className="cu-host-link" href={addr}>
                  {k.nameOf(who)}
                  {handle ? <span className="cu-handle"> @{handle}</span> : null}
                </a>
              ) : (
                <span>{k.nameOf(who)}</span>
              )}
              {removable ? (
                <button
                  type="button"
                  className="cu-b sm ghost"
                  aria-label={t("Remove {name}", { name: k.nameOf(who) })}
                  onClick={set(hosts.filter((x) => x !== who))}
                >
                  {t("Remove", { $ctx: "Button: stop this person from hosting this event" })}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {k.closed ? null : (
        <>
          <div className="cu-inline">
            <button type="button" className="cu-b sm" onClick={() => setAdding(true)}>
              {t("Add Host")}
            </button>
            {hosts.includes(k.me) ? null : (
              <button type="button" className="cu-b sm" onClick={set([...hosts, k.me])}>
                {t("Add Myself as Host")}
              </button>
            )}
          </div>
          <Sheet open={adding} onOpenChange={setAdding} title={t("Add Host")} closeLabel={t("Close")} className="cu-sheet">
            <Picker k={k} e={e} add={(who) => void set([...hosts, who])()} done={() => setAdding(false)} />
          </Sheet>
        </>
      )}
    </div>
  );
}

function Picker({
  k,
  e,
  add,
  done,
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly add: (who: string) => void;
  readonly done: () => void;
}): ReactNode {
  const { t } = k;
  const [q, setQ] = useState("");
  const trimmed = q.trim();
  const rawWant = trimmed.toLowerCase();
  const want = rawWant.startsWith("@") ? rawWant.slice(1) : rawWant;
  const people = hostCandidates(k, e)
    .filter((who) => !e.hosts.includes(who))
    .map((who) => ({ who, name: k.nameOf(who), handle: handleOf(k, who) }))
    .filter(
      (p) =>
        !want ||
        p.name.toLowerCase().includes(want) ||
        (p.handle?.toLowerCase().includes(want) ?? false) ||
        p.who.toLowerCase().includes(want),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 30);
  const customCandidate = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  const exactPerson = people.find(
    (p) =>
      p.who.toLowerCase() === customCandidate.toLowerCase() ||
      p.name.toLowerCase() === customCandidate.toLowerCase() ||
      (p.handle?.toLowerCase() ?? "") === customCandidate.toLowerCase(),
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

  return (
    <>
      <input
        className="cu-sheet-in"
        type="search"
        value={q}
        placeholder={t("Search by name or account")}
        aria-label={t("Search by name or account")}
        autoComplete="off"
        onChange={(x) => setQ(x.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") {
            if (exactPerson !== undefined) {
              ev.preventDefault();
              add(exactPerson.who);
              done();
            } else if (canAddCustom && people.length === 0) {
              ev.preventDefault();
              add(customCandidate);
              done();
            }
          }
        }}
      />
      <ul className="cu-people">
        {people.map((p) => (
          <li key={p.who}>
            <button
              type="button"
              className="cu-person"
              aria-label={t("Add {name}", { name: p.name })}
              onClick={() => {
                add(p.who);
                done();
              }}
            >
              <Mark id={p.who} size={32} />
              <span className="cu-person-body">
                <b>{p.name}</b>
                <span className="cu-person-id">{p.handle ? `@${p.handle}` : p.who.slice(0, 16)}</span>
              </span>
            </button>
          </li>
        ))}
        {canAddCustom ? (
          <li>
            <button
              type="button"
              className="cu-person"
              aria-label={t("Add {name}", { name: customCandidate })}
              onClick={() => {
                add(customCandidate);
                done();
              }}
            >
              <Mark id={customCandidate} size={32} />
              <span className="cu-person-body">
                <b>＋ {t("Add “{name}”", { name: customCandidate })}</b>
              </span>
            </button>
          </li>
        ) : null}
        {!people.length && !canAddCustom ? <li className="cu-sheet-meta">{t("No results")}</li> : null}
      </ul>
      <p className="cu-sheet-meta">{t("Sent to this city and this event", { $key: true })}</p>
    </>
  );
}
