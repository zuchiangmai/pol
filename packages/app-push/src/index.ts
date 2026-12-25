import { field, fields } from "@pol/boot/config";
import { LISTING_TYPE, WITHDRAWAL_TYPE } from "@pol/contract/market";
import { domain, fmt } from "@pol/locale/words";
import { isBlobRef, type Value } from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { PushError, pushOf } from "./push.ts";

export { type PushCommandOps, type PushCommands, pushCommands } from "./commands.ts";
export type { Change, Code, Details, NewApp, Push, PushApp, PushModel } from "./model.ts";
export { SUMMARY_MAX } from "./model.ts";
export { PushError } from "./push.ts";

export const name = "app-push";
export const about = {
  title: "Publish",
  summary: "Publish your own apps, release updates, or take them down",
  version: pkg.version,
  home: "/push",
};
export const inject = ["store", "projections", "services", "keys"];

export interface Config {
  readonly city: string;
  readonly label: string;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("This city"),
});

const tPol = domain("pol-push");
const tKiln = domain("kiln");
const tEmbassy = domain("embassy");

export function apply(ctx: Context, config: Config): void {
  const { model, app } = pushOf(ctx, config);
  ctx.provide("model.push", model);

  const me = (): string | undefined => ctx.get("keys")?.did();
  const here = (): string => (config.label === "本城" || config.label === "This city" ? tPol("This city") : config.label);
  const signer = (did: string): string => (did === me() && model.sources.push.getSnapshot().myName) || short(did);

  const word = (body: Readonly<Record<string, unknown>> | undefined, field: string): string => {
    const value = body?.[field];
    if (typeof value !== "string") throw new PushError(`the record has no ${field}`);
    return value;
  };
  ctx.keys.describe(LISTING_TYPE, (record, body) => ({
    title: tPol("Publish {title}", { title: word(body, "title") }),
    rows: [
      [tEmbassy("Signature"), signer(record.by)],
      [tKiln("Version"), word(body, "version")],
      [tPol("App file"), fmt.bytes(listingBytesOf(body))],
      [tPol("Visible"), tPol("{city} Workshop, now", { city: here() })],
    ],
    yes: tPol("Sign and Publish"),
  }));
  ctx.keys.describe(WITHDRAWAL_TYPE, (record, body) => {
    const latest = app(word(body, "app"))?.latest;
    if (!latest) throw new PushError(`no app ${word(body, "app")} of yours is in ${config.city}`);
    return body?.ok === false
      ? {
          title: tPol("Publish {title} Again", { title: latest.title }),
          rows: [
            [tEmbassy("Signature"), signer(record.by)],
            [tKiln("Version"), latest.version],
            [tPol("Visible"), tPol("{city} Workshop, now", { city: here() })],
          ],
          yes: tPol("Sign and Publish"),
        }
      : {
          title: tPol("Withdraw {title}", { title: latest.title }),
          rows: [
            [tEmbassy("Signature"), signer(record.by)],
            [tKiln("Workshop"), tPol("No longer shown")],
            [tPol("People who installed it"), tPol("Keeps working, no more updates")],
          ],
          yes: tPol("Sign and Withdraw"),
        };
  });
}

function short(did: string): string {
  return did.length > 20 ? `${did.slice(0, 12)}…${did.slice(-4)}` : did;
}

function bytesOf(code: string): number {
  return new TextEncoder().encode(code).length;
}

function listingBytesOf(body: Readonly<Record<string, unknown>> | undefined): number {
  const bundle = body?.bundle as Value | undefined;
  if (bundle !== undefined && isBlobRef(bundle)) {
    let total = Number(bundle.size);
    const chunks = body?.chunks;
    if (chunks !== null && typeof chunks === "object" && !Array.isArray(chunks)) {
      for (const value of Object.values(chunks)) {
        const ref = value as Value;
        if (isBlobRef(ref)) total += Number(ref.size);
      }
    }
    return total;
  }
  const code = body?.code;
  if (typeof code !== "string") throw new PushError("the record has no code");
  return bytesOf(code);
}
