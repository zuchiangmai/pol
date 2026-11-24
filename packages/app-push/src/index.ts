// 出品 (push; zumind 0133, 0135): where a resident publishes their apps to the
// city's workshop, releases new versions, changes an app's name, summary,
// category and icon, and withdraws them. It writes
// app/listing and app/withdrawal records; the workshop reads them and
// publishes nothing itself, and neither package imports the other. What an
// app needs, services and record types, is read from its code (0135), not
// typed in. Only residents publish (0124); a coordinator's takedown and
// default install stay on the workshop's app page (0123).
//
// It is a core plugin of the boot group, so it runs with its real ctx (0132).
// This is its object layer: the model (push.ts), which it provides as the
// service model.push, and what the person's dialog says of the two record
// types it signs. Its page is its interface plugin (client/), which draws the
// model at /push.

import { field, fields } from "@pol/boot/config";
import { LISTING_TYPE, WITHDRAWAL_TYPE } from "@pol/contract/market";
import { domain, fmt } from "@pol/locale/words";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { PushError, pushOf } from "./push.ts";

export type { Change, Code, Details, NewApp, Push, PushApp, PushModel } from "./model.ts";
export { SUMMARY_MAX } from "./model.ts";
export { PushError } from "./push.ts";

export const name = "app-push";
export const about = { title: "出品", summary: "发布自己的应用、发新版本、撤下", version: pkg.version, home: "/push" };
export const inject = ["store", "projections", "services", "keys"];

export interface Config {
  /** The city this device lives in. */
  readonly city: string;
  /** Its name, as people say it. */
  readonly label: string;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("本城"),
});

// The dialog's words (packages/ui words.ts): V0.2's sentences in their domains, so their translations apply; pol's own in pol-push.
const tPol = domain("pol-push");
const tKiln = domain("kiln");
const tEmbassy = domain("embassy");

export function apply(ctx: Context, config: Config): void {
  const { model, app } = pushOf(ctx, config);
  ctx.provide("model.push", model);

  const me = (): string | undefined => ctx.get("keys")?.did();
  // The default label is the source word 本城, said in the person's words; a city's own name is said as it is.
  const here = (): string => (config.label === "本城" ? tPol("本城") : config.label);
  // Who signs, in the dialog: the person by the name on their card; the short form of the DID while they have none.
  const signer = (did: string): string => (did === me() && model.sources.push.getSnapshot().myName) || short(did);

  // What the person's dialog says of the two record types 出品 owns (zumind
  // 0137): read from the record and body being signed, whoever asks. The
  // shipped device does not ask for these (zumind 0142); this is for a device
  // whose layer lists them as sensitive again.
  const word = (body: Readonly<Record<string, unknown>> | undefined, field: string): string => {
    const value = body?.[field];
    if (typeof value !== "string") throw new PushError(`the record has no ${field}`);
    return value;
  };
  ctx.keys.describe(LISTING_TYPE, (record, body) => ({
    title: tPol("发布{title}", { title: word(body, "title") }),
    rows: [
      [tEmbassy("签名"), signer(record.by)],
      [tKiln("版本"), word(body, "version")],
      [tPol("应用文件"), fmt.bytes(bytesOf(word(body, "code")))],
      [tPol("可见"), tPol("{city}工坊，立即", { city: here() })],
    ],
    yes: tPol("签名并发布"),
  }));
  ctx.keys.describe(WITHDRAWAL_TYPE, (record, body) => {
    const latest = app(word(body, "app"))?.latest;
    if (!latest) throw new PushError(`no app ${word(body, "app")} of yours is in ${config.city}`);
    return body?.ok === false
      ? {
          title: tPol("重新发布{title}", { title: latest.title }),
          rows: [
            [tEmbassy("签名"), signer(record.by)],
            [tKiln("版本"), latest.version],
            [tPol("可见"), tPol("{city}工坊，立即", { city: here() })],
          ],
          yes: tPol("签名并发布"),
        }
      : {
          title: tPol("撤下{title}", { title: latest.title }),
          rows: [
            [tEmbassy("签名"), signer(record.by)],
            [tKiln("工坊"), tPol("不再显示")],
            [tPol("已安装者"), tPol("照常使用，不再更新")],
          ],
          yes: tPol("签名并撤下"),
        };
  });
}

function short(did: string): string {
  return did.length > 20 ? `${did.slice(0, 12)}…${did.slice(-4)}` : did;
}

/** The size of an app's code as a file: its UTF-8 bytes. */
function bytesOf(code: string): number {
  return new TextEncoder().encode(code).length;
}
