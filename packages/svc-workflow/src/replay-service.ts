import type { AgentCommandEnv } from "@pol/svc-city-mcp";
import { isWho, SvcFailure } from "@pol/svc-kit";
import type { ReplayTranscriptions, ReplayTranslations } from "@pol/svc-venue";
import type { Context } from "cordis";
import { hash } from "./rules.ts";
import type { CityServices, ServiceDriver } from "./services.ts";

const translationService = "translation";
const transcriptionService = "transcription";

export function translationDriver(port: ReplayTranslations): ServiceDriver {
  return {
    id: translationService,
    name: "Replay subtitles",
    request: (href, lang) => port.request(href, lang),
    manage: (fn) => port.manage(fn),
    enable: () => port.enable(),
    current: (item) => port.current(item),
    refresh: () => port.refresh(),
    step: (item, answers, allowed) => port.step(item, answers, allowed),
  };
}

export function transcriptionDriver(port: ReplayTranscriptions): ServiceDriver {
  return {
    id: transcriptionService,
    name: "Replay transcription",
    request: (href, lang) => port.request(href, lang),
    manage: (fn) => port.manage(fn),
    enable: () => port.enable(),
    current: (item) => port.current(item),
    refresh: () => port.refresh(),
    step: (item, answers, allowed, budgetMicros) => port.step(item, answers, allowed, budgetMicros),
  };
}

function fields(properties: Record<string, string>, optional: readonly string[] = []) {
  const optionalSet = new Set(optional);
  return {
    type: "map" as const,
    fields: Object.fromEntries(Object.entries(properties).map(([id, doc]) => [id, { type: "string" as const, doc }])),
    req: Object.keys(properties).filter((id) => !optionalSet.has(id)),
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
      doc: "List active city services before requesting Replay subtitles or transcription on a public Replay.",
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
        const requestId = hash(env.personalJob, translationService, href, language);
        try {
          const receipt = await services.commission(
            asker,
            { service: translationService, href, language, requestId },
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
    name: "archive_transcribe",
    command: {
      effect: "write",
      doc: "Ask the city's transcription Bot to transcribe audio or fill transcript gaps on a public Replay. Use its Archive path, never private audio. Returns a receipt, not proof of delivery. Do not transcribe again while queued.",
      args: fields(
        {
          href: "Public Replay path beginning with /archive/",
          language: "Optional primary language code hint, e.g. en or zh (default auto)",
        },
        ["language"],
      ),
      async run({ href, language }, env) {
        const asker = owner(env);
        if (typeof href !== "string" || (language !== undefined && typeof language !== "string")) throw new SvcFailure("bad");
        const targetLang = language?.trim() || "auto";
        const requestId = hash(env.personalJob, transcriptionService, href, targetLang);
        try {
          const receipt = await services.commission(
            asker,
            { service: transcriptionService, href, language: targetLang, requestId },
            env.personalJob,
            () => owner(env) === asker,
          );
          return { ok: true, data: { receipt } };
        } catch (e) {
          if (!(e instanceof SvcFailure)) throw e;
          return { ok: true, data: { error: "Check the active service, language hint and public Replay." } };
        }
      },
    },
  });
  ctx.tools.register({
    ...policy,
    name: "archive_progress",
    command: {
      effect: "read",
      doc: "Check one of your public Replay subtitle or transcription requests and return its verified link if ready.",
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
      doc: "Stop following your public Replay subtitle or transcription request. Other subscribers and public work remain active.",
      args: ticket,
      async run({ id }, env) {
        return { ok: true, data: { receipt: services.withdraw(owner(env), ownedReceipt(env, id).id) } };
      },
    },
  });
}
