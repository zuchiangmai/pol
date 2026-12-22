import { cell, classifyServiceFailure, refusal } from "@pol/app-kit";
import { description as AI_SERVICE } from "@pol/contract/svc/ai";
import type { description as quotaDescription } from "@pol/contract/svc/quota";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import type { SvcBridge, Variable } from "@pol/device";
import { chatParameters, PROVIDER_CATALOG } from "@pol/svc-kit/catalog";
import { descriptionCid, type ServiceClient, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { servicesCommands } from "./commands.ts";
import type {
  PersonalAiConfig,
  PersonalAiInput,
  ServiceDirectoryInfo,
  ServiceDirectorySnapshot,
  ServiceRow,
  Services,
  ServicesModel,
  SocialAccountState,
  SourceCard,
  SourceKey,
} from "./model.ts";

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const SVC = "svc.";
const PERSONAL_AI_ID = "personal-ai";
const ENV_AI_URL = "POL_PERSONAL_AI_BASE_URL";
const ENV_AI_MODEL = "POL_PERSONAL_AI_MODEL";
const ENV_AI_LABEL = "POL_PERSONAL_AI_LABEL";
const ENV_AI_KEY = "POL_PERSONAL_AI_KEY";

function bridgeOf(ctx: Context, platform: SocialPlatform): SvcBridge | undefined {
  return ctx.get(`svc.${platform}`) as SvcBridge | undefined;
}

function directoryInfoOf(raw: ServiceDirectorySnapshot | undefined): ServiceDirectoryInfo | undefined {
  if (!raw) return undefined;
  const hasObservation =
    raw.services.length > 0 ||
    Object.keys(raw.active).length > 0 ||
    raw.phase !== "discovering" ||
    raw.authState !== "anonymous" ||
    raw.errorWord !== undefined;
  if (!hasObservation) return undefined;
  return {
    phase: raw.phase,
    directoryMode: raw.directoryMode,
    authState: raw.authState,
    ...(raw.did !== undefined ? { did: raw.did } : {}),
    ...(raw.city !== undefined ? { city: raw.city } : {}),
    ownerEpoch: raw.ownerEpoch,
    credentialGeneration: raw.credentialGeneration,
    services: [...raw.services],
    active: { ...raw.active },
    updatedAt: raw.updatedAt,
    ...(raw.retryAt !== undefined ? { retryAt: raw.retryAt } : {}),
    ...(raw.errorWord !== undefined ? { errorWord: raw.errorWord } : {}),
  };
}

function readPersonalAi(ctx: Context): PersonalAiConfig | undefined {
  const baseUrl = ctx.env.read(ENV_AI_URL)?.trim();
  const model = ctx.env.read(ENV_AI_MODEL)?.trim();
  if (!baseUrl || !model) return undefined;
  const label = ctx.env.read(ENV_AI_LABEL)?.trim() || "本机 / 个人 AI";
  const hasKey = ctx.env.list().some((v) => v.name === ENV_AI_KEY);
  return { label, baseUrl, model, hasKey };
}

function personalAiError(call: string, word: string, status: number, detail: string): Error {
  return Object.assign(new Error(detail), { name: "ServiceError", service: "ai", call, word, err: word, status, detail });
}

function createPersonalAiBridge(ctx: Context, cfg: PersonalAiConfig): SvcBridge {
  const owner = ctx.get("keys", false)?.did();
  const base = cfg.baseUrl.replace(/\/+$/, "");
  const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  const provider = PROVIDER_CATALOG.find((item) => item.defaultBase && `${item.defaultBase}/chat/completions` === endpoint)?.id ?? "custom";
  return {
    name: "ai",
    spec: descriptionCid(AI_SERVICE),
    description: AI_SERVICE,
    async call(name: string, input: ValueMap): Promise<ValueMap> {
      if (ctx.get("keys", false)?.did() !== owner) throw personalAiError(name, "unavailable", 400, "Account changed.");
      if (name === "state") {
        return { key: "ok", provider: cfg.label, from: "host", at: 0, model: cfg.model };
      }
      if (name !== "chat") {
        throw personalAiError(name, "unsupported", 400, `personal-ai does not support call ${name}`);
      }
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (ctx.env.list().some((v) => v.name === ENV_AI_KEY)) {
        headers.authorization = `Bearer {{${ENV_AI_KEY}}}`;
      }
      const body: Record<string, unknown> = {
        model: cfg.model,
        messages: input.messages,
        ...chatParameters(
          { provider, model: cfg.model },
          {
            ...(typeof input.max === "number" && input.max > 0 ? { maxTokens: input.max } : {}),
            ...(Array.isArray(input.tools) ? { tools: input.tools } : {}),
          },
        ),
      };
      if (input.json === true) body.response_format = { type: "json_object" };
      if (Array.isArray(input.tools) && input.tools.length > 0) body.tools = input.tools;
      const res = await ctx.env.fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw personalAiError(
          "chat",
          res.status === 401 || res.status === 403 ? "invalid" : "failed",
          res.status,
          text || `HTTP ${res.status}`,
        );
      }
      const data = (await res.json()) as {
        choices?: { message?: { content?: string | null; tool_calls?: unknown[] }; finish_reason?: string }[];
        model?: string;
        usage?: { total_tokens?: number };
      };
      const choice = data.choices?.[0];
      const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
      const calls = Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : undefined;
      return {
        text,
        model: typeof data.model === "string" && data.model !== "" ? data.model : cfg.model,
        tokens: typeof data.usage?.total_tokens === "number" ? data.usage.total_tokens : 0,
        cut: choice?.finish_reason === "length",
        ...(calls && calls.length > 0 ? { calls: calls as ValueMap["calls"] } : {}),
      };
    },
  };
}

export function servicesModel(ctx: Context): ServicesModel {
  let socialState: readonly SocialAccountState[] = [];
  let stopPersonalAi: (() => void) | undefined;
  let offeredKey = "";

  const syncPersonalAiOffer = (): void => {
    const cfg = readPersonalAi(ctx);
    const nextKey = cfg ? JSON.stringify(cfg) : "";
    if (nextKey === offeredKey) return;
    if (stopPersonalAi) {
      stopPersonalAi();
      stopPersonalAi = undefined;
    }
    offeredKey = nextKey;
    if (!cfg) return;
    stopPersonalAi = ctx.services.offer("ai", {
      id: PERSONAL_AI_ID,
      kind: "local",
      label: cfg.label,
      bridge: createPersonalAiBridge(ctx, cfg),
    });
  };

  syncPersonalAiOffer();

  const keyOf = (variable: Variable): SourceKey => {
    const value = variable.secret ? undefined : ctx.env.read(variable.name);
    return {
      name: variable.name,
      secret: variable.secret,
      value,
      set: variable.secret || (value !== undefined && value !== ""),
      hosts: variable.hosts,
    };
  };

  const read = (): Services => {
    const rows: readonly ServiceRow[] = ctx.services.list();
    const bySource = new Map<string, { source: ServiceRow["sources"][number]; services: string[] }>();
    for (const row of rows) {
      for (const source of row.sources) {
        const card = bySource.get(source.id) ?? { source, services: [] };
        card.services.push(row.name);
        bySource.set(source.id, card);
      }
    }
    const variables = ctx.env.list();
    const cards: SourceCard[] = [...bySource.values()].map(({ source, services }) => ({
      source,
      services,
      keys: variables.filter((v) => v.plugins.includes(source.id)).map(keyOf),
    }));
    const loose = variables.filter((v) => !v.plugins.some((p) => bySource.has(p))).map(keyOf);
    const hasSocial = rows.some((r) => (SOCIAL_PLATFORMS as readonly string[]).includes(r.name) && r.active !== undefined);
    const personalAi = readPersonalAi(ctx);
    const directory = directoryInfoOf(ctx.services.directory?.());
    return {
      rows,
      cards,
      loose,
      ...(hasSocial ? { social: socialState } : {}),
      ...(personalAi ? { personalAi } : {}),
      ...(directory ? { directory } : {}),
    };
  };

  const table = cell(read());
  let live = true;
  const stopDirectory = ctx.services.directorySource?.subscribe(() => again());
  ctx.effect(
    () => () => {
      live = false;
      stopDirectory?.();
      if (stopPersonalAi) {
        stopPersonalAi();
        stopPersonalAi = undefined;
      }
    },
    "services.table",
  );

  const again = (): void => {
    if (!live) return;
    const was = table.getSnapshot();
    const now = read();
    const rows = same(now.rows, was.rows) ? was.rows : now.rows;
    const cards = same(now.cards, was.cards) ? was.cards : now.cards;
    const loose = same(now.loose, was.loose) ? was.loose : now.loose;
    const social = same(now.social, was.social) ? was.social : now.social;
    const personalAi = same(now.personalAi, was.personalAi) ? was.personalAi : now.personalAi;
    const directory = same(now.directory, was.directory) ? was.directory : now.directory;
    if (
      rows !== was.rows ||
      cards !== was.cards ||
      loose !== was.loose ||
      social !== was.social ||
      personalAi !== was.personalAi ||
      directory !== was.directory
    ) {
      table.set({
        rows,
        cards,
        loose,
        ...(social !== undefined ? { social } : {}),
        ...(personalAi !== undefined ? { personalAi } : {}),
        ...(directory !== undefined ? { directory } : {}),
      });
    }
  };

  const refreshSocial = async (): Promise<void> => {
    if (!live) return;
    const did = ctx.get("keys", false)?.did();
    const next: SocialAccountState[] = [];
    for (const platform of SOCIAL_PLATFORMS) {
      const bridge = bridgeOf(ctx, platform);
      if (!bridge) continue;
      if (!did) {
        next.push({ platform, on: false, broken: false, authKind: platform === "bsky" ? "password" : "oauth", queued: 0 });
        continue;
      }
      try {
        const res = await bridge.call("state", {});
        const acc =
          res.account && typeof res.account === "object" && !Array.isArray(res.account)
            ? (res.account as Record<string, unknown>)
            : undefined;
        next.push({
          platform,
          on: res.on === true,
          broken: res.broken === true,
          authKind: typeof res.authKind === "string" ? res.authKind : "password",
          queued: typeof res.queued === "number" ? res.queued : Number(res.queued ?? 0),
          ...(acc && typeof acc.id === "string" && typeof acc.handle === "string"
            ? {
                account: {
                  id: acc.id,
                  handle: acc.handle,
                  name: typeof acc.name === "string" ? acc.name : acc.handle,
                  ...(typeof acc.avatar === "string" ? { avatar: acc.avatar } : {}),
                },
              }
            : {}),
        });
      } catch (err) {
        const failure = classifyServiceFailure(err, { dispatched: true });
        next.push({
          platform,
          on: false,
          broken: failure.kind === "auth_expired",
          authKind: platform === "bsky" ? "password" : "oauth",
          queued: 0,
        });
      }
    }
    if (!live || ctx.get("keys", false)?.did() !== did) return;
    socialState = next;
    again();
  };

  const settled = (): Promise<void> =>
    ctx.services.settled().then(
      () => {
        again();
        return refreshSocial();
      },
      () => {
        again();
        return refreshSocial();
      },
    );

  ctx.on("internal/service", (name) => {
    if (name.startsWith(SVC)) void settled();
  });
  ctx.on("services/changed", () => void settled());
  void settled();

  ctx.on("env/changed", () => {
    socialState = [];
    syncPersonalAiOffer();
    again();
  });
  ctx.on("keys/loaded", () => {
    void ctx.env.syncFromDisk().then(
      () => settled(),
      () => settled(),
    );
  });
  ctx.on("keys/unloaded", () => {
    socialState = [];
    syncPersonalAiOffer();
    again();
  });

  const update = async <T>(change: () => T) => {
    if (!ctx.get("keys", false)?.did()) {
      throw Object.assign(new Error("Sign in first."), {
        word: "auth",
        nextStep: "Run pol identity accounts, then pol identity unlock --did <DID> before changing service settings.",
      });
    }
    const result = await ctx.env.update(change);
    await settled();
    return result;
  };

  const configurePersonalAi = (input: PersonalAiInput): void => {
    const baseUrl = input.baseUrl.trim();
    const model = input.model.trim();
    const label = input.label.trim() || "本机 / 个人 AI";
    const { hostname: host, origin } = new URL(baseUrl);
    const priorKey = ctx.env.list().find((v) => v.name === ENV_AI_KEY);
    if (priorKey && input.key === undefined) {
      const priorUrl = ctx.env.read(ENV_AI_URL);
      if (!priorUrl || !URL.canParse(priorUrl) || new URL(priorUrl).origin !== origin || !priorKey.hosts.includes(host)) {
        throw refusal("Enter a key for the new address or clear the previous key.");
      }
    }
    ctx.env.set(ENV_AI_URL, baseUrl, { secret: false });
    ctx.env.set(ENV_AI_MODEL, model, { secret: false });
    ctx.env.set(ENV_AI_LABEL, label, { secret: false });
    const granted = [ENV_AI_URL, ENV_AI_MODEL, ENV_AI_LABEL];
    if (input.key !== undefined) {
      const cleanKey = input.key.trim();
      if (cleanKey) {
        ctx.env.set(ENV_AI_KEY, cleanKey, { secret: true, hosts: [host] });
        granted.push(ENV_AI_KEY);
      } else {
        ctx.env.delete(ENV_AI_KEY);
      }
    } else if (priorKey) {
      granted.push(ENV_AI_KEY);
    }
    ctx.env.grant(PERSONAL_AI_ID, granted);
    ctx.env.grant(ctx.fiber.name, granted);
    if (input.activate === true) {
      ctx.services.choose("ai", PERSONAL_AI_ID);
    } else if (input.activate === false && ctx.services.list().some((row) => row.name === "ai" && row.chosen === PERSONAL_AI_ID)) {
      ctx.services.choose("ai", undefined);
    }
  };
  const clearPersonalAi = (): void => {
    ctx.env.delete(ENV_AI_URL);
    ctx.env.delete(ENV_AI_MODEL);
    ctx.env.delete(ENV_AI_LABEL);
    ctx.env.delete(ENV_AI_KEY);
    const current = ctx.services.list().find((r) => r.name === "ai");
    if (current?.chosen === PERSONAL_AI_ID) {
      ctx.services.choose("ai", undefined);
    }
  };

  const commands = servicesCommands({
    async snapshot() {
      await ctx.env.syncFromDisk();
      again();
      return table.getSnapshot();
    },
    async aiUsage(input) {
      await ctx.services.settled();
      const row = ctx.services.list().find((item) => item.name === "quota");
      const bridge: ServiceClient<typeof quotaDescription> | undefined = ctx.get("svc.quota");
      if (!bridge || !row?.sources.some((source) => source.id === row.active && source.kind === "city")) {
        throw refusal("This city doesn’t offer AI usage.");
      }
      return bridge.call("ai-usage", input);
    },
    choose: (service, source) => update(() => ctx.services.choose(service, source)),
    setKey: (name, value) => update(() => ctx.env.set(name, value)),
    deleteKey: (name) => update(() => ctx.env.delete(name)),
    importEnv: (text) => update(() => ctx.env.import(text).length),
    configurePersonalAi: (input) => update(() => configurePersonalAi(input)),
    clearPersonalAi: () => update(clearPersonalAi),
  });

  return {
    sources: {
      services: {
        getSnapshot: table.getSnapshot,
        subscribe(listener) {
          const off = table.subscribe(listener);
          again();
          void refreshSocial();
          return off;
        },
      },
      ...(ctx.services.directorySource ? { directory: ctx.services.directorySource } : {}),
    },
    commands,
  };
}
