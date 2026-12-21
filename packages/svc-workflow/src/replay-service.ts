import type { AgentCommandEnv } from "@pol/svc-agent";
import { isWho, SvcFailure } from "@pol/svc-kit";
import type { ReplayTranslations } from "@pol/svc-venue";
import type { Context } from "cordis";
import { hash } from "./rules.ts";
import type { CityServices, ServiceDriver } from "./services.ts";

const service = "translation";
export function translationDriver(port: ReplayTranslations): ServiceDriver {
  return {
    id: service,
    name: "Replay subtitles",
    request: (href, lang) => port.request(href, lang),
    manage: (fn) => port.manage(fn),
    enable: () => port.enable(),
    current: (item) => port.current(item),
    refresh: () => port.refresh(),
    step: (item, answers, allowed) => port.step(item, answers, allowed),
  };
}

function fields(properties: Record<string, string>) {
  return {
    type: "map" as const,
    fields: Object.fromEntries(Object.entries(properties).map(([id, doc]) => [id, { type: "string" as const, doc }])),
    req: Object.keys(properties),
  };
}
export function registerCommissions(ctx: Context, services: CityServices) {
  const policy = { plugin: "archive", who: "resident", capability: "records", personal: true } as const;
  const ticket = fields({ id: "Your service receipt ID" });
  function owner(env: AgentCommandEnv) {
    env.signal.throwIfAborted();
    if (!env.personalJob || !env.ownsPersonalJob?.(env.personalJob) || !isWho(ctx, env.city, env.asker, "resident"))
      throw new SvcFailure("deny");
    return env.asker;
  }
  function ownedReceipt(env: AgentCommandEnv, id: unknown) {
    const [receipt] = services.progress(owner(env), { id: String(id) });
    if (!receipt?.job || !env.ownsPersonalJob?.(receipt.job)) throw new SvcFailure("deny");
    return receipt;
  }
  ctx.tools.register({
    ...policy,
    name: "archive_services",
    command: {
      effect: "read",
      doc: "List active city services before requesting work on a public Replay.",
      args: fields({}),
      async run(_, env) {
        owner(env);
        return { ok: true, data: { services: services.directory() } };
      },
    },
  });
  ctx.tools.register({
    ...policy,
    name: "archive_translate",
    command: {
      effect: "write",
      doc: "Ask the city's translation Bot for subtitles on a public Replay. Use its Archive path, never private text. Returns a receipt, not proof of delivery. Do not translate again while queued.",
      args: fields({ href: "Public Replay path beginning with /archive/", language: "Target language code, e.g. th" }),
      async run({ href, language }, env) {
        const asker = owner(env);
        if (typeof href !== "string" || typeof language !== "string") throw new SvcFailure("bad");
        const requestId = hash(env.personalJob, service, href, language);
        try {
          const receipt = await services.commission(
            asker,
            { service, href, language, requestId },
            env.personalJob,
            () => owner(env) === asker,
          );
          return { ok: true, data: { receipt } };
        } catch (e) {
          if (!(e instanceof SvcFailure)) throw e;
          return { ok: true, data: { error: "Check the active service, supported language and public Replay." } };
        }
      },
    },
  });
  ctx.tools.register({
    ...policy,
    name: "archive_progress",
    command: {
      effect: "read",
      doc: "Check one of your public Replay subtitle requests and return its verified link if ready.",
      args: ticket,
      async run({ id }, env) {
        return { ok: true, data: { receipts: [ownedReceipt(env, id)] } };
      },
    },
  });
  ctx.tools.register({
    ...policy,
    name: "archive_withdraw",
    command: {
      effect: "write",
      doc: "Stop following your subtitle request. Other subscribers and public work remain active.",
      args: ticket,
      async run({ id }, env) {
        return { ok: true, data: { receipt: services.withdraw(owner(env), ownedReceipt(env, id).id) } };
      },
    },
  });
}
