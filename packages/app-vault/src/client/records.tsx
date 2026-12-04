import { cell, derive, type Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { fmt, sentence } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-desk/model";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import { VAULT_HOME } from "../model.ts";
import { recordCountUnit } from "./count.ts";
import "./records.css";

interface VaultRecordsFace {
  readonly hooks: { readonly count: Source<number | undefined> };
}

type Props = EntryProps<"desk.widget", VaultRecordsFace, never, "pol-vault">;

/** The way into the person's 数据舱, with how many records this device keeps once it has counted them. */
export function VaultRecords({ mark, name, useCount, t }: Props): ReactNode {
  const count = useCount((n) => n);
  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href={VAULT_HOME} />
      <a className="vault-w" href={VAULT_HOME}>
        {count === undefined ? null : (
          <span className="vault-w-count">
            <b>{fmt.number(count)}</b>
            <span>{t("{n, plural, one {record} other {records}}", { n: count })}</span>
          </span>
        )}
        <span className="vault-w-where">{t("Kept on this device")}</span>
      </a>
    </DeskCard>
  );
}

/** Puts 数据舱's widget on the home, counting the device's records while the home draws it. Returns the way to take it off. */
export function records(ctx: Context): () => void {
  const counted = ctx.get("projections")?.register(recordCountUnit());
  const count: Source<number | undefined> = counted
    ? derive([counted, counted.status], (n, status) => (status.ready && status.error === undefined ? n : undefined))
    : cell<number | undefined>(undefined);
  const widget: DeskWidget = {
    shape: "small",
    shapes: ["medium"],
    page: "share",
    what: () => sentence("pol-vault", "How many records this device keeps"),
  };
  const face: VaultRecordsFace = { hooks: { count } };
  const off = ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "vault/records",
        label: () => sentence("pol-vault", "Data Vault"),
        order: 30,
        locale: "pol-vault",
        inject: () => ({ ...face, widget }),
      },
      VaultRecords,
    ),
  );
  return () => {
    off();
    counted?.dispose();
  };
}
