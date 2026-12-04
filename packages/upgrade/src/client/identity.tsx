import { type ReactNode, useState } from "react";
import type { Found } from "../guide.ts";
import { labelOf } from "../old.ts";
import type { Role } from "../records.ts";
import { type FlightRef, markOf, PersonMark } from "./mark.tsx";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";
import emblem from "./zuzalu.png";

const ROLE = { $ctx: "Row name: this person's role in the city (resident, coordinator, curator)" };
const BETWEEN = { $ctx: "between the sentences of one message" };

/** What a person is in the city, in the words the product has for it: the highest office they hold, else a resident. */
export function roleWord(roles: readonly Role[], words: Pick<UpgradeWords, "os" | "embassy">): string {
  if (roles.includes("coordinator")) return words.os("Coordinator");
  if (roles.includes("curator")) return words.os("Curator");
  if (roles.includes("inviter")) return words.embassy("Inviter");
  return words.os("Resident");
}

/** Zuzalu's emblem, as it is. */
export function Crest({ className = "upg-crest" }: { readonly className?: string }): ReactNode {
  return (
    <div className={className}>
      <img className="upg-emb" src={emblem} alt="Zuzalu" width={72} height={72} />
    </div>
  );
}

interface IdentityScreenProps {
  readonly people: readonly Found[];
  readonly waits?: { readonly id: string; readonly unchecked: boolean };
  readonly begin: (id: string) => Promise<void>;
  readonly registering?: boolean;
  readonly flight: FlightRef;
  readonly words: UpgradeWords;
}

export function IdentityScreen({ people, waits, begin, registering = false, flight, words }: IdentityScreenProps): ReactNode {
  const { upgrade: t, id: tId, kernel: tKernel } = words;
  const [starting, setStarting] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState<{ readonly id: string; readonly why: string } | undefined>(undefined);
  const single = people.length === 1;

  const start = async (id: string): Promise<void> => {
    setStarting(id);
    setFailed(undefined);
    try {
      await begin(id);
    } catch (err) {
      setFailed({ id, why: err instanceof Error ? err.message : String(err) });
    } finally {
      setStarting(undefined);
    }
  };

  const status = (id: string): ReactNode => {
    if (starting === id)
      return (
        <p className="upg-status">
          {registering ? t("Registering with PLC…") : tId("Asking the city whether this identity was upgraded…")}
        </p>
      );
    if (failed?.id === id) return <p className="upg-status bad">{tId("The upgrade didn’t succeed: {why}", { why: failed.why })}</p>;
    if (waits?.id !== id) return null;
    return (
      <p className="upg-status">
        {waits.unchecked
          ? tId(
              "The city says this identity was upgraded on another device, but this device hasn’t checked it yet. Press again in a moment: that identity is kept, and no second one is created.",
            )
          : tId(
              "Can’t connect to the city, so it isn’t known yet whether this identity was upgraded on another device. So that you don’t become two people, this device won’t upgrade yet. Press again when you’re online: the city is asked first, and an identity upgraded elsewhere keeps the same new identity; only otherwise is one created.",
            )}
      </p>
    );
  };

  const stays = (
    <p className="upg-line">
      {t("After the upgrade, you’re still the same person in the new version.")}
      {tId("", BETWEEN)}
      {tId("The old version’s data on this device is only read, never changed or deleted.")}
    </p>
  );

  return (
    <>
      <Crest className="upg-crest upg-in" />
      {single ? null : (
        <p {...enter(1, "upg-line")}>
          {tId(
            "This device has {n} identities from the old version. Pick one to continue: a device holds one identity at a time; upgrade the others on other devices, or sign out here and come back.",
            {
              n: people.length,
            },
          )}
        </p>
      )}
      {people.map((person, i) => (
        <section key={person.id} {...enter(i + 2)} data-old={person.id} aria-label={labelOf(person)}>
          <div className="upg-card upg-rows">
            <div className="upg-who">
              <PersonMark value={markOf(person.id)} size={56} slot="card" {...(single || starting === person.id ? { flight } : {})} />
              <div>
                <div className="upg-name">{labelOf(person)}</div>
                <div className="upg-sub">{t("Old version")}</div>
              </div>
            </div>
            {person.preview?.handle ? (
              <div className="upg-row">
                <span>{tKernel("Name")}</span>
                <span className="upg-val">@{person.preview.handle.name}</span>
              </div>
            ) : null}
            {person.preview?.member ? (
              <div className="upg-row">
                <span>{t("Role", ROLE)}</span>
                <span className="upg-val">{roleWord(person.preview.roles, words)}</span>
              </div>
            ) : null}
            {person.preview ? (
              <div className="upg-row">
                <span>{t("Records")}</span>
                <span className="upg-val">{t("{n}", { n: person.preview.records })}</span>
              </div>
            ) : null}
          </div>
          {single ? stays : null}
          <button type="button" className="btn primary upg-wide" disabled={starting !== undefined} onClick={() => void start(person.id)}>
            {tId("Upgrade to the new version")}
          </button>
          <div aria-live="polite">{status(person.id)}</div>
        </section>
      ))}
      {single ? null : stays}
    </>
  );
}
