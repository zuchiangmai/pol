// 升级你的身份: the old identity (or identities) the person may go on as, each
// on a card with what the city knows of it (the model's preview), and one
// button a card. Reached with V0.2's keyring in this browser, or with the
// identity an old recovery key gave.

import { type ReactNode, useState } from "react";
import type { Found } from "../guide.ts";
import { labelOf } from "../old.ts";
import type { Role } from "../records.ts";
import { type FlightRef, markOf, PersonMark } from "./mark.tsx";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";
import emblem from "./zuzalu.png";

const ROLE = { $ctx: "一行的名字：这个人在城里的身份（居民、协调者、策展人）" };
const BETWEEN = { $ctx: "between the sentences of one message" };

/** What a person is in the city, in the words the product has for it: the highest office they hold, else a resident. */
export function roleWord(roles: readonly Role[], words: Pick<UpgradeWords, "os" | "embassy">): string {
  if (roles.includes("coordinator")) return words.os("协调者");
  if (roles.includes("curator")) return words.os("策展人");
  if (roles.includes("inviter")) return words.embassy("邀请人");
  return words.os("居民");
}

/** Zuzalu's emblem, as it is. */
export function Crest({ className = "upg-crest" }: { readonly className?: string }): ReactNode {
  return (
    <div className={className}>
      <img className="upg-emb" src={emblem} alt="Zuzalu" width={72} height={72} />
    </div>
  );
}

export interface IdentityScreenProps {
  readonly people: readonly Found[];
  /** The one whose upgrade was begun and cannot be settled now: nothing was made. */
  readonly waits?: { readonly id: string; readonly unchecked: boolean };
  /** Begins as one of them (the model's `begin`). */
  readonly begin: (id: string) => Promise<void>;
  /** The new did:zu is being registered in the PLC directory (the identity step's `registering`). */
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
      return <p className="upg-status">{registering ? t("正在 PLC 注册…") : tId("正在查本城有没有这个身份的升级记录…")}</p>;
    if (failed?.id === id) return <p className="upg-status bad">{tId("没有升级成功：{why}", { why: failed.why })}</p>;
    if (waits?.id !== id) return null;
    return (
      <p className="upg-status">
        {waits.unchecked
          ? tId("本城说这个身份已在别的设备上升级过，但这台设备还没核对上。稍后再点一次，会沿用那个身份，不会新建第二个。")
          : tId(
              "无法连接到本城，还不能确定这个身份是否已在别的设备上升级过。为了不变成两个人，这台设备先不升级。联网后再点一次：那时会先查本城，已经升级过的沿用同一个新身份，没有才新建。",
            )}
      </p>
    );
  };

  const stays = (
    <p className="upg-line">
      {t("升级后你在新版里还是同一个人。")}
      {tId("", BETWEEN)}
      {tId("旧版存在这台设备上的数据只读，不改也不删。")}
    </p>
  );

  return (
    <>
      <Crest className="upg-crest upg-in" />
      {single ? null : (
        <p {...enter(1, "upg-line")}>
          {tId("这台设备上有 {n} 个旧版的身份。选一个继续：一台设备一次只有一个身份，其余的可以在别的设备上升级，或者在这里退出后再来。", {
            n: people.length,
          })}
        </p>
      )}
      {people.map((person, i) => (
        <section key={person.id} {...enter(i + 2)} data-old={person.id} aria-label={labelOf(person)}>
          <div className="upg-card upg-rows">
            <div className="upg-who">
              {/* The mark that travels is the one of the identity being begun; with one card, that one. */}
              <PersonMark value={markOf(person.id)} size={56} slot="card" {...(single || starting === person.id ? { flight } : {})} />
              <div>
                <div className="upg-name">{labelOf(person)}</div>
                <div className="upg-sub">{t("旧版")}</div>
              </div>
            </div>
            {person.preview?.handle ? (
              <div className="upg-row">
                <span>{tKernel("名字")}</span>
                <span className="upg-val">@{person.preview.handle.name}</span>
              </div>
            ) : null}
            {person.preview?.member ? (
              <div className="upg-row">
                <span>{t("身份", ROLE)}</span>
                <span className="upg-val">{roleWord(person.preview.roles, words)}</span>
              </div>
            ) : null}
            {person.preview ? (
              <div className="upg-row">
                <span>{t("你的记录")}</span>
                <span className="upg-val">{t("{n} 条", { n: person.preview.records })}</span>
              </div>
            ) : null}
          </div>
          {single ? stays : null}
          <button type="button" className="btn primary upg-wide" disabled={starting !== undefined} onClick={() => void start(person.id)}>
            {tId("升级到新版")}
          </button>
          <div aria-live="polite">{status(person.id)}</div>
        </section>
      ))}
      {single ? null : stays}
    </>
  );
}
