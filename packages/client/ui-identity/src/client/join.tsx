// The last two screens of 新建身份 (owner 2026-11-22, the board's A4 and
// A5): 入城 (/new/join), the fourth of its parts, where the person asks to
// join the city as 申请加入 on the passport's visa does (ctx.passport ask),
// or leaves it for later; and 欢迎 (/new/done), the upgrade's 迁移完成 for a
// new identity: the city's mark, the person's card, the recovery key kept and
// how they stand in the city, and 进入桌面. Someone who lives in the city
// already, or whose join waits, is not asked again: the row leads them on to
// 欢迎 (index.ts).

import type { MainProps, Source } from "@pol/ui";
import { type ReactNode, useState } from "react";
import type { Person } from "../model.ts";
import { DoneHead, enter, type Row, Rows, Stages, stageNames, WhoCard } from "./journey.tsx";
import { type Chrome, cityName, IdentityPage } from "./page.tsx";
import { standingWord } from "./receive.tsx";

/** How the person stands in the city (the passport's word): none while it cannot be read. */
export type Standing = "none" | "visitor" | "waiting" | "resident";

export interface JoinFace extends Chrome {
  readonly hooks: {
    readonly person: Source<Person | undefined>;
    readonly ready: Source<boolean>;
    readonly standing: Source<Standing>;
  };
  /** Signs a join (the passport's 申请加入); resolves to how the person stands then. Rejects with what to say. */
  readonly ask: () => Promise<Standing>;
  /** The page an invitation is taken on (the passport). */
  readonly invite: string;
  /** Where 进入桌面 leads: the page 新建身份 was opened from, else the desktop. */
  readonly leave: () => void;
}

export type JoinProps = MainProps<JoinFace, "pol-identity">;

export function JoinPage(props: JoinProps): ReactNode {
  const { useReady, usePanelInfo, renderFactorySlot, back, words } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  return (
    <IdentityPage title={words.kernel("新建身份")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Ask key={move} {...props} /> : null}
    </IdentityPage>
  );
}

function Ask({ ask, invite, go, useCity, words, t }: JoinProps): ReactNode {
  const city = useCity((c) => c.did);
  const name = cityName(
    useCity((c) => c.name),
    words,
  );
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const send = async (): Promise<void> => {
    setBusy(true);
    setSaid("");
    try {
      await ask();
      go("/new/done");
    } catch (err) {
      setSaid(t("没有发出申请：{why}", { why: err instanceof Error ? err.message : String(err) }));
      setBusy(false);
    }
  };
  return (
    <div className="jr">
      <Stages at="join" part={0.5} names={stageNames(t)} label={t("新建身份的进度")} />
      <h2 {...enter(0)}>{t("申请加入本城")}</h2>
      <p {...enter(1, "muted")}>{t("协调者同意后，你就是本城居民：可以发起活动、在广场发言、存档。")}</p>
      <WhoCard mark={city} name={name} line={t("本城")} i={2} />
      <p {...enter(3, "jr-aside")}>
        {t("有邀请码？")}
        <button className="link" type="button" onClick={() => go(invite)}>
          {t("用邀请码入城")}
        </button>
      </p>
      <div className="jr-acts">
        <button className="btn primary" type="button" disabled={busy} onClick={() => void send()}>
          {busy ? t("正在发送…") : t("发送申请")}
        </button>
        <button className="link" type="button" disabled={busy} onClick={() => go("/new/done")}>
          {t("先逛逛，以后再申请")}
        </button>
      </div>
      <p className="jr-said warn" aria-live="polite">
        {said}
      </p>
    </div>
  );
}

/** 欢迎: what 新建身份 came to. */
export function DonePage(props: JoinProps): ReactNode {
  const { usePerson, useStanding, useCity, leave, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const person = usePerson((p) => p);
  const standing = useStanding((s) => s);
  const city = useCity((c) => c.did);
  const here = useCity((c) => standingWord(c, t));
  const resident = useCity((c) => c.resident);
  if (!person) return null;
  const name = person.name ?? person.handle ?? "";
  const rows: Row[] = [
    person.recovery === "unsaved"
      ? { id: "key", label: t("恢复密钥"), state: "wait", text: t("还没存好") }
      : { id: "key", label: t("恢复密钥"), state: "done", text: t("已确认") },
    resident
      ? { id: "city", label: t("本城"), state: "done", text: here }
      : standing === "waiting"
        ? { id: "city", label: t("本城"), state: "wait", text: t("等待协调者准入") }
        : { id: "city", label: t("本城"), state: "wait", text: t("还没加入") },
  ];
  return (
    <IdentityPage title={words.kernel("新建身份")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        <DoneHead city={city} title={name ? t("欢迎，{name}", { name }) : t("欢迎")} />
        <WhoCard
          mark={person.did}
          name={name || t("你")}
          line={person.handle ?? `${person.did.slice(0, 12)}…${person.did.slice(-6)}`}
          i={2}
        />
        <Rows rows={rows} label={t("新建身份的进度")} i={3} />
        <p className="muted">
          {resident ? "" : standing === "waiting" ? t("协调者同意后，你就是本城居民。") : t("随时可以在护照里申请加入本城。")}
        </p>
        <div className="jr-acts">
          <button className="btn primary" type="button" onClick={leave}>
            {t("进入桌面")}
          </button>
        </div>
      </div>
    </IdentityPage>
  );
}
