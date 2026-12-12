import {
  AI_CAPABILITY_PROFILE_IDS,
  AI_CAPABILITY_PROFILES,
  type AiAccessStanding,
  type AiCapabilityProfileId,
  type AiQueryablePlugin,
  type AiSlot,
  type AiSubCapability,
  CAPABILITY_BY_ID,
  CAPABILITY_CATALOG,
  type CityRoutes,
  dedicatedAiTarget,
  defaultCityRoutes,
  type ModelTarget,
  PROVIDER_BY_ID,
  PROVIDER_CATALOG,
  PROVIDER_CATEGORIES,
  resolveAiCapabilityProfile,
  resolveAiChain,
  resolveArtChain,
  resolveSttChain,
  SERVICE_CATEGORIES,
  type ServiceCategory,
} from "@pol/svc-kit/catalog";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useMemo, useState } from "react";
import type {
  Embassy,
  EmbassyAppKey,
  EmbassyConfigState,
  EmbassyKey,
  EmbassyProvider,
  EmbassyRoutesUpdate,
  EmbassySwitch,
} from "../model.ts";
import { Card, Head, Ico, keyMark } from "./parts.tsx";
import type { Desk, EmbassyProps, T } from "./types.ts";

const SEP = " · ";
const NO_APPS: NonNullable<Embassy["apps"]> = {};
const NO_SWITCHES: readonly EmbassySwitch[] = [];
const TONE: Readonly<Record<string, string>> = { ok: " on", low: " warn", empty: " seal", invalid: " seal" };
const CHANNEL_PROVIDERS = new Set(["x", "ins", "fb", "threads", "neynar"]);

function said(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function buildFallbackConfig(
  keys: Readonly<Record<string, EmbassyKey>>,
  apps: Readonly<Record<string, readonly EmbassyAppKey[]>>,
): EmbassyConfigState {
  const providers: EmbassyProvider[] = PROVIDER_CATALOG.map((meta) => {
    const legacyKey = keys[meta.id];
    const appPlatform = meta.id === "neynar" ? "farcaster" : meta.id;
    const legacyApp = apps[appPlatform];
    if (legacyKey) {
      return {
        id: meta.id,
        label: meta.label,
        category: meta.category,
        summary: meta.summary,
        custom: false,
        ...(meta.defaultBase ? { baseUrl: meta.defaultBase } : {}),
        status: legacyKey.state,
        from: legacyKey.from,
        at: legacyKey.at,
        ...(legacyKey.balance ? { balance: legacyKey.balance } : {}),
        ...(legacyKey.currency ? { currency: legacyKey.currency } : {}),
        fields: meta.fields.map((f) => ({
          name: f.name,
          label: f.label,
          envName: f.envName,
          set: legacyKey.state !== "missing",
          from: legacyKey.from,
        })),
        powers: [...meta.powers],
      };
    }
    if (legacyApp) {
      const hasField = (list: readonly EmbassyAppKey[] | undefined, fieldName: string): boolean =>
        list?.some((a) => a.name === fieldName && a.set) === true;
      const allSet =
        meta.id === "ins"
          ? (() => {
              const hasOwnId = hasField(legacyApp, "appId");
              const hasOwnSecret = hasField(legacyApp, "appSecret");
              if (hasOwnId && hasOwnSecret) return true;
              if (hasOwnId || hasOwnSecret) return false;
              return hasField(apps.fb, "appId") && hasField(apps.fb, "appSecret");
            })()
          : legacyApp.length > 0 && legacyApp.every((a) => a.set);
      const from: "city" | "host" | "" = legacyApp.some((a) => a.from === "city")
        ? "city"
        : legacyApp.some((a) => a.from === "host")
          ? "host"
          : "";
      return {
        id: meta.id,
        label: meta.label,
        category: meta.category,
        summary: meta.summary,
        custom: false,
        status: allSet ? "ok" : "missing",
        from,
        at: 0,
        fields: meta.fields.map((f) => {
          const found = legacyApp.find((a) => a.name === f.name);
          return {
            name: f.name,
            label: f.label,
            envName: f.envName,
            set: found?.set === true,
            from: found?.from ?? "",
          };
        }),
        powers: [...meta.powers],
      };
    }
    return {
      id: meta.id,
      label: meta.label,
      category: meta.category,
      summary: meta.summary,
      custom: false,
      ...(meta.defaultBase ? { baseUrl: meta.defaultBase } : {}),
      status: "missing",
      from: "",
      at: 0,
      fields: meta.fields.map((f) => ({ name: f.name, label: f.label, envName: f.envName, set: false, from: "" })),
      powers: [...meta.powers],
    };
  });

  const routes = defaultCityRoutes();
  const hasKey = (provider: string): boolean => {
    const found = providers.find((p) => p.id === provider);
    return found ? found.status !== "missing" : false;
  };
  return {
    providers,
    routes,
    resolved: {
      aiMain: resolveAiChain(routes, "main", hasKey),
      aiFast: resolveAiChain(routes, "fast", hasKey),
      aiVision: resolveAiChain(routes, "vision", hasKey),
      aiWriting: resolveAiChain(routes, "writing", hasKey),
      aiAssistant: resolveAiChain(routes, "assistant", hasKey),
      aiCuration: resolveAiChain(routes, "curation", hasKey),
      aiOperations: resolveAiChain(routes, "operations", hasKey),
      art: resolveArtChain(routes, hasKey),
      stt: resolveSttChain(routes, hasKey),
    },
  };
}

function useConfigState(props: EmbassyProps): EmbassyConfigState {
  const config = props.useEmbassy((s) => s.config);
  const keys = props.useEmbassy((s) => s.keys);
  const apps = props.useEmbassy((s) => s.apps ?? NO_APPS);
  return useMemo(() => config ?? buildFallbackConfig(keys, apps), [config, keys, apps]);
}

function categoryTitle(id: string): string {
  return SERVICE_CATEGORIES.find((c) => c.id === id)?.title ?? id;
}

function capabilityTitle(id: string): string {
  return CAPABILITY_BY_ID.get(id)?.title ?? id;
}

function providerLabel(providers: readonly EmbassyProvider[], id: string): string {
  return providers.find((p) => p.id === id)?.label ?? PROVIDER_BY_ID.get(id)?.label ?? id;
}

function formatTarget(providers: readonly EmbassyProvider[], target: ModelTarget): string {
  return `${providerLabel(providers, target.provider)} · ${target.model}`;
}

function providerReady(p: EmbassyProvider): boolean {
  return p.status !== "missing" && p.status !== "invalid" && p.status !== "empty";
}

function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function subCapabilityLabel(t: T, cap: AiSubCapability): string {
  switch (cap) {
    case "records":
      return t("Records");
    case "blobs":
      return t("Blobs");
    case "vision":
      return t("Vision");
    case "web":
      return t("Web");
    case "art":
      return t("Image Generation");
  }
}

function pluginDomainLabel(t: T, plugin: AiQueryablePlugin): string {
  switch (plugin) {
    case "events":
      return t("Events");
    case "archive":
      return t("Archive");
    case "who":
      return t("Passport");
    case "post":
      return t("Post");
    case "bulletin":
      return t("Notices");
    case "live":
      return t("Live");
    case "spaces":
      return t("Space");
    case "embassy":
      return t("Embassy");
    case "role":
      return t("Roles");
  }
}

interface ProfileForm {
  readonly pin: boolean;
  readonly provider: string;
  readonly model: string;
  readonly who: AiAccessStanding;
  readonly think: boolean;
  readonly caps: readonly AiSubCapability[];
  readonly plugins: readonly AiQueryablePlugin[];
}

function initialProfileForm(id: AiCapabilityProfileId, routes: CityRoutes): ProfileForm {
  const spec = AI_CAPABILITY_PROFILES[id];
  const resolved = resolveAiCapabilityProfile(routes, id, () => true);
  const pinned = dedicatedAiTarget(routes, spec.slot);
  const provider = pinned?.provider ?? routes.ai.main.provider;
  const model = pinned?.model ?? modelSuggestionsFor(provider, spec.slot, routes)[0] ?? routes.ai.main.model;
  return {
    pin: Boolean(pinned),
    provider,
    model,
    who: resolved.who,
    think: resolved.think,
    caps: resolved.capabilities,
    plugins: resolved.plugins,
  };
}

function pinnedTarget(form: ProfileForm): { readonly provider: string; readonly model: string; readonly zdr?: boolean } {
  return {
    provider: form.provider,
    model: form.model.trim(),
    ...(form.provider === "openrouter" ? { zdr: true } : {}),
  };
}

function profileRouteUpdate(forms: Readonly<Record<AiCapabilityProfileId, ProfileForm>>): EmbassyRoutesUpdate {
  const writing = forms.writing;
  const assistant = forms.assistant;
  const curation = forms.curation;
  const operations = forms.operations;
  const pinned = (form: ProfileForm): boolean => form.pin && Boolean(form.provider) && form.model.trim() !== "";
  return {
    ...(pinned(writing) ? { aiWriting: pinnedTarget(writing) } : { clearAiWriting: true }),
    ...(pinned(assistant) ? { aiAssistant: pinnedTarget(assistant) } : { clearAiAssistant: true }),
    ...(pinned(curation) ? { aiCuration: pinnedTarget(curation) } : { clearAiCuration: true }),
    ...(pinned(operations) ? { aiOperations: pinnedTarget(operations) } : { clearAiOperations: true }),
  };
}

function profilePolicyUpdate(forms: Readonly<Record<AiCapabilityProfileId, ProfileForm>>): NonNullable<EmbassyRoutesUpdate["profiles"]> {
  const profiles: { -readonly [K in AiCapabilityProfileId]?: NonNullable<EmbassyRoutesUpdate["profiles"]>[K] } = {};
  for (const id of AI_CAPABILITY_PROFILE_IDS) {
    const form = forms[id];
    profiles[id] = { who: form.who, think: form.think, capabilities: form.caps, plugins: form.plugins };
  }
  return profiles;
}

function resolvedKey(id: AiCapabilityProfileId): "aiWriting" | "aiAssistant" | "aiCuration" | "aiOperations" {
  switch (id) {
    case "writing":
      return "aiWriting";
    case "assistant":
      return "aiAssistant";
    case "curation":
      return "aiCuration";
    case "operations":
      return "aiOperations";
  }
}

function standingLabel(t: T, who: AiAccessStanding): string {
  switch (who) {
    case "resident":
      return t("Residents");
    case "curator":
      return t("Curators");
    case "coordinator":
      return t("Coordinators");
  }
}

function RouteSlot({
  t,
  label,
  hint,
  configured,
  chain,
  providers,
  base,
}: {
  readonly t: T;
  readonly label: string;
  readonly hint: string;
  readonly configured: ModelTarget | undefined;
  readonly chain: readonly ModelTarget[];
  readonly providers: readonly EmbassyProvider[];
  readonly base: string;
}): ReactNode {
  const primary = chain[0];
  const backups = chain.slice(1, 3);
  return (
    <div className="em-route-slot">
      <div className="em-route-top">
        <b>{label}</b>
        <span className={`em-tag${primary ? " on" : " warn"}`}>{configured ? t("Pinned") : t("Auto-Chain")}</span>
      </div>
      {primary ? (
        <p className="em-route-val">{formatTarget(providers, primary)}</p>
      ) : (
        <p className="em-route-val miss">
          {t("Not ready · ")}
          <a href={`${base}/providers`}>{t("Configure provider key")}</a>
        </p>
      )}
      <p className="em-route-meta">
        {backups.length > 0 ? t("Fallback: {list}", { list: backups.map((b) => formatTarget(providers, b)).join(" → ") }) : hint}
      </p>
    </div>
  );
}

function AssistantDetails({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, props, closed, base, open } = desk;
  const config = props.useEmbassy((s) => s.config);
  if (!config) return <span className="m em-key-facts">{t("Unverified")}</span>;

  const { providers, resolved } = config;
  const [primary, ...backups] = resolved.aiAssistant;
  const model = providers.find((p) => p.id === primary?.provider);
  const cloud = providers.find((p) => p.id === "exe");
  const ready = primary && model?.status === "ok" && cloud?.status === "ok";
  const details = (provider: EmbassyProvider | undefined, name: string): string => {
    switch (provider?.status) {
      case "ok":
        return name;
      case "invalid":
        return [name, t("Key rejected")].join(SEP);
      case "empty":
        return [name, t("Insufficient balance")].join(SEP);
      case "unreachable":
        return [name, t("Couldn’t connect")].join(SEP);
      default:
        return [name, t("Unverified")].join(SEP);
    }
  };
  const setup = (provider?: EmbassyProvider): ReactNode => {
    if (closed) return t("Not configured");
    if (provider) {
      return (
        <button type="button" className="em-inline-link" onClick={() => open({ kind: "providerKey", provider })}>
          {t("Configure Cloud Computer")}
        </button>
      );
    }
    return (
      <a className="em-inline-link" href={`${base}/providers`}>
        {t("Configure Model")}
      </a>
    );
  };
  return (
    <span className="em-agent-facts">
      <span>{t("Chat Model")}</span>
      <span>{primary && model?.status !== "missing" ? details(model, formatTarget(providers, primary)) : setup()}</span>
      {backups.length ? (
        <>
          <span>{t("Fallback Model")}</span>
          <span>{backups.map((b) => formatTarget(providers, b)).join(" → ")}</span>
        </>
      ) : null}
      <span>{t("Cloud Computer")}</span>
      <span>{cloud?.status === "missing" ? setup(cloud) : details(cloud, providerLabel(providers, "exe"))}</span>
      <span>{t("Workspace")}</span>
      <span>{t("Saved automatically")}</span>
      {ready ? <span className="em-tag on">{t("Keys verified")}</span> : null}
    </span>
  );
}

export function CapabilitiesPage({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, base, props, run, open, closed } = desk;
  const config = useConfigState(props);
  const active = props.useEmbassy((s) => s.services ?? []);
  const switches = props.useEmbassy((s) => s.switches ?? NO_SWITCHES);
  const busy = props.useSwitching((p) => p);
  const cat = props.useStore((s) => s.capabilityCategory);
  const offered = useMemo(() => new Map(switches.map((w) => [w.id, w])), [switches]);
  const isOn = (id: string): boolean => offered.get(id)?.on ?? active.includes(id);

  const extraIds = useMemo(() => switches.map((w) => w.id).filter((id) => !CAPABILITY_BY_ID.has(id)), [switches]);
  const allCapabilities = useMemo(
    () => [
      ...CAPABILITY_CATALOG,
      ...extraIds.map((id) => ({
        id: id as (typeof CAPABILITY_CATALOG)[number]["id"],
        category: "infra" as ServiceCategory,
        title: id,
        summary: "",
        stopNotice: "",
        providers: [] as const,
        keyless: true,
        switchable: true,
        consumers: [] as const,
      })),
    ],
    [extraIds],
  );

  const enabledCount = allCapabilities.filter((c) => isOn(c.id)).length;
  const readyByCapability = useMemo(() => {
    const map = new Map<string, EmbassyProvider[]>();
    for (const p of config.providers) {
      if (!providerReady(p)) continue;
      for (const cap of p.powers) {
        const list = map.get(cap) ?? [];
        list.push(p);
        map.set(cap, list);
      }
    }
    return map;
  }, [config.providers]);

  const visibleCategories = useMemo(
    () => SERVICE_CATEGORIES.filter((c) => (!cat || c.id === cat) && allCapabilities.some((cap) => cap.category === c.id)),
    [cat, allCapabilities],
  );

  return (
    <>
      <Head
        title={t("Capabilities & Routing", {
          $ctx: "Embassy settings page one: switches for this city's services and multi-model routing policy",
        })}
        sub={t("{on} / {total} capabilities enabled", { on: enabledCount, total: allCapabilities.length })}
      >
        {closed ? null : (
          <button type="button" className="em-b primary" data-edit-routes="" onClick={() => open({ kind: "routes" })}>
            <Ico name="sliders" size={17} />
            {t("Edit Routing")}
          </button>
        )}
      </Head>

      <div className="em-stack">
        <Card
          title={t("Model Routing Policy")}
          right={
            <a className="em-more" href={`${base}/providers`}>
              {t("Manage Providers")}
              <Ico name="right" size={15} />
            </a>
          }
        >
          <div className="em-route-grid" data-routes-summary="">
            <RouteSlot
              t={t}
              label={t("Main Model")}
              hint={t("Opinion summaries, topic synthesis, and primary reasoning")}
              configured={config.routes.ai.main}
              chain={config.resolved.aiMain}
              providers={config.providers}
              base={base}
            />
            {AI_CAPABILITY_PROFILE_IDS.map((id) => {
              const spec = AI_CAPABILITY_PROFILES[id];
              const profile = resolveAiCapabilityProfile(config.routes, id, () => true);
              const capsSummary = profile.capabilities.map((c) => subCapabilityLabel(t, c)).join(", ");
              const meta = `${standingLabel(t, profile.who)} · ${capsSummary || t("Text only")}`;
              const chainKey = resolvedKey(id);
              return (
                <RouteSlot
                  key={id}
                  t={t}
                  label={t(spec.title)}
                  hint={meta}
                  configured={dedicatedAiTarget(config.routes, spec.slot)}
                  chain={config.resolved[chainKey]}
                  providers={config.providers}
                  base={base}
                />
              );
            })}
            <RouteSlot
              t={t}
              label={t("Fast & Batch")}
              hint={t("ZuTalk translation, title extraction, and Echo verification")}
              configured={config.routes.ai.fast}
              chain={config.resolved.aiFast}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("Vision")}
              hint={t("Poster recognition and multimodal understanding")}
              configured={config.routes.ai.vision}
              chain={config.resolved.aiVision}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("Image Generation")}
              hint={t("Event badge and illustration generation")}
              configured={config.routes.art}
              chain={config.resolved.art}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("Speech to text")}
              hint={t("Async recording transcription and speaker diarization")}
              configured={config.routes.stt}
              chain={config.resolved.stt}
              providers={config.providers}
              base={base}
            />
          </div>
        </Card>

        <div className="em-tools">
          <div className="em-chips" role="tablist" aria-label={t("Filter by capability domain")}>
            <button type="button" className={`em-chip${cat === "" ? " on" : ""}`} onClick={() => props.actions.setCapabilityCategory("")}>
              {t("All")}
              <i>{allCapabilities.length}</i>
            </button>
            {SERVICE_CATEGORIES.map((c) => {
              const count = allCapabilities.filter((cap) => cap.category === c.id).length;
              if (count === 0) return null;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`em-chip${cat === c.id ? " on" : ""}`}
                  onClick={() => props.actions.setCapabilityCategory(c.id)}
                >
                  {t(c.title)}
                  <i>{count}</i>
                </button>
              );
            })}
          </div>
        </div>

        <div className="em-cap-grid">
          {visibleCategories.map((group) => {
            const items = allCapabilities.filter((c) => c.category === group.id);
            const onInGroup = items.filter((c) => isOn(c.id)).length;
            return (
              <Card key={group.id} title={t(group.title)} right={<span className="em-cnt">{`${onInGroup} / ${items.length}`}</span>}>
                <p className="em-quiet em-cat-desc">{t(group.summary)}</p>
                <ul className="em-rows em-svcs">
                  {items.map((cap) => {
                    const on = isOn(cap.id);
                    const own = offered.get(cap.id);
                    const readyProviders = readyByCapability.get(cap.id) ?? [];
                    return (
                      <li key={cap.id} data-svc={cap.id} className={on || own ? "" : "done"}>
                        <span className="grow">
                          <span className="em-cap-head">
                            <b>{t(cap.title)}</b>
                            {cap.consumers.length > 0 ? (
                              <span className="em-caps">
                                {cap.consumers.map((app) => (
                                  <i key={app}>{t(app)}</i>
                                ))}
                              </span>
                            ) : null}
                          </span>
                          {cap.summary ? <span className="m">{t(cap.summary)}</span> : null}
                          {cap.id === "agent" ? (
                            on ? (
                              <AssistantDetails desk={desk} />
                            ) : own && !closed ? (
                              <span className="m em-key-facts">{t("Off")}</span>
                            ) : null
                          ) : (
                            <span className="m em-key-facts">
                              {cap.providers.length > 0 ? (
                                readyProviders.length > 0 ? (
                                  t("Powered by: {list}", { list: readyProviders.map((p) => p.label).join("、") })
                                ) : cap.keyless ? (
                                  t("Open sources work without a key; add providers to unlock more channels")
                                ) : (
                                  <>
                                    {t("No provider key configured · ")}
                                    <a className="em-inline-link" href={`${base}/providers`}>
                                      {t("Configure")}
                                    </a>
                                  </>
                                )
                              ) : (
                                t("Built into host · No external key needed")
                              )}
                            </span>
                          )}
                          {own ? null : (
                            <span className="m em-key-facts" data-fixed="">
                              {t("Set by the server’s operator", {
                                $ctx: "Host service row: whether this service is on is set by the server operator in configuration; coordinators cannot switch it",
                              })}
                            </span>
                          )}
                        </span>
                        {own && !closed ? (
                          <Switch
                            checked={on}
                            disabled={busy.has(cap.id)}
                            aria-label={t(cap.title)}
                            data-switch={cap.id}
                            onCheckedChange={(next) =>
                              next ? void run(() => props.setService(cap.id, true))() : open({ kind: "service", id: cap.id })
                            }
                          />
                        ) : (
                          <span className={`em-tag${on ? " on" : ""}`}>
                            {on ? t("On") : !own && cap.id === "agent" ? t("Unverified") : t("Off")}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function ProvidersPage({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, props, run, open, closed } = desk;
  const config = useConfigState(props);
  const probing = props.useProbing((p) => p);
  const cat = props.useStore((s) => s.providerCategory);
  const query = props.useStore((s) => s.providerQuery);

  const configuredCount = config.providers.filter((p) => p.status !== "missing").length;
  const needle = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    const list = config.providers.filter((p) => {
      if (cat === "configured" && p.status === "missing") return false;
      if (cat && cat !== "configured" && p.category !== cat) return false;
      if (!needle) return true;
      const fieldsHit = p.fields.some((f) => f.envName.toLowerCase().includes(needle) || f.label.toLowerCase().includes(needle));
      const powersHit = p.powers.some((cap) => capabilityTitle(cap).toLowerCase().includes(needle) || cap.toLowerCase().includes(needle));
      return (
        p.id.toLowerCase().includes(needle) ||
        p.label.toLowerCase().includes(needle) ||
        p.summary.toLowerCase().includes(needle) ||
        fieldsHit ||
        powersHit
      );
    });
    return [...list].sort((a, b) => {
      const aSet = a.status !== "missing" ? 0 : 1;
      const bSet = b.status !== "missing" ? 0 : 1;
      if (aSet !== bSet) return aSet - bSet;
      return 0;
    });
  }, [config.providers, cat, needle]);

  const probe = (providerId: string): Promise<void> => (props.probeProvider ? props.probeProvider(providerId) : props.probeKey(providerId));

  const removeCustom = (customId: string): Promise<void> =>
    props.removeCustomProvider ? props.removeCustomProvider(customId) : Promise.resolve();

  return (
    <>
      <Head
        title={t("Third-Party Providers", {
          $ctx: "Embassy settings page two: all third-party provider keys and custom endpoints, managed by category",
        })}
        sub={t("{ready} / {total} providers configured", { ready: configuredCount, total: config.providers.length })}
      >
        {closed ? null : (
          <button type="button" className="em-b primary" data-add-custom="" onClick={() => open({ kind: "customProvider" })}>
            <Ico name="plus" size={17} />
            {t("Add Custom Endpoint")}
          </button>
        )}
      </Head>

      <div className="em-tools">
        <label className="em-search">
          <Ico name="search" size={17} />
          <input
            type="search"
            value={query}
            placeholder={t("Search providers, capabilities, or env vars…")}
            aria-label={t("Search third-party providers")}
            onChange={(e) => props.actions.setProviderQuery(e.target.value)}
          />
        </label>
        <div className="em-chips" role="tablist" aria-label={t("Filter by provider category")}>
          <button type="button" className={`em-chip${cat === "" ? " on" : ""}`} onClick={() => props.actions.setProviderCategory("")}>
            {t("All")}
            <i>{config.providers.length}</i>
          </button>
          <button
            type="button"
            className={`em-chip${cat === "configured" ? " on" : ""}`}
            onClick={() => props.actions.setProviderCategory("configured")}
          >
            {t("Configured")}
            <i>{configuredCount}</i>
          </button>
          {PROVIDER_CATEGORIES.map((c) => {
            const count = config.providers.filter((p) => p.category === c.id).length;
            return (
              <button
                key={c.id}
                type="button"
                className={`em-chip${cat === c.id ? " on" : ""}`}
                onClick={() => props.actions.setProviderCategory(c.id)}
              >
                {t(c.title)}
                <i>{count}</i>
              </button>
            );
          })}
        </div>
      </div>

      <Card>
        {filtered.length === 0 ? (
          <p className="em-quiet">
            {t("No matching third-party providers. Clear your filters or add a custom OpenAI-compatible endpoint.")}
          </p>
        ) : (
          <ul className="em-rows em-keys em-providers">
            {filtered.map((p) => {
              const on = p.status !== "missing";
              const st = on ? p.status : "";
              const meta = PROVIDER_BY_ID.get(p.id);
              const canProbe = on && (meta?.probeSupported === true || p.custom);
              const busy = probing.has(p.id);
              const from = on ? (p.from === "city" ? t("City key") : p.from === "host" ? t("Server key") : "") : "";
              const bal = on && p.balance ? t("Balance: {amount}", { amount: p.currency ? `${p.currency} ${p.balance}` : p.balance }) : "";
              const checked = on && p.at ? t("Checked {time}", { time: fmt.stamp(p.at) }) : "";
              const endpoint = p.custom ? hostOf(p.baseUrl) : "";
              const facts = [from, endpoint, bal, checked].filter(Boolean).join(SEP);
              const customShortId = p.custom && p.id.startsWith("custom:") ? p.id.slice(7) : p.id;
              return (
                <li key={p.id} data-provider={p.id} data-key={p.id}>
                  <span className="grow">
                    <span className="em-prov-title">
                      <b>{p.label}</b>
                      <span className="em-cat-badge">{t(categoryTitle(p.category))}</span>
                      {p.custom ? <span className="em-tag light">{t("Custom")}</span> : null}
                    </span>
                    <span className="m em-prov-desc">{p.custom && p.baseUrl ? `${p.summary} · ${p.baseUrl}` : t(p.summary)}</span>
                    {p.powers.length > 0 ? (
                      <span className="em-powers">
                        <span>{t("Powers")}</span>
                        {p.powers.map((cap) => (
                          <i key={cap}>{t(capabilityTitle(cap))}</i>
                        ))}
                      </span>
                    ) : null}
                    {facts ? (
                      <span className="m em-key-facts" data-facts="">
                        {facts}
                      </span>
                    ) : null}
                  </span>
                  <span className="em-prov-acts">
                    <span className={`em-tag${on ? TONE[st] || (st ? "" : " on") : ""}`} data-state={on ? st || "on" : "off"}>
                      {!on ? t("Not set up", { $ctx: "Key status" }) : st ? keyMark(t, st) : t("Set up", { $ctx: "Key status" })}
                    </span>
                    {canProbe ? (
                      <button type="button" className="em-b sm ghost" disabled={busy} data-probe="" onClick={run(() => probe(p.id))}>
                        {busy
                          ? t("Checking…", { $ctx: "Button: the server is checking this API key" })
                          : t("Check", {
                              $ctx: "Button: have the server check right now whether this API key works and what balance remains",
                            })}
                      </button>
                    ) : null}
                    {closed ? null : (
                      <button
                        type="button"
                        className="em-b sm"
                        data-config-provider={p.id}
                        onClick={() => open({ kind: "providerKey", provider: p })}
                      >
                        {on ? t("Replace", { $ctx: "Button: swap in a different key" }) : t("Set Up", { $ctx: "Button: set up a key" })}
                      </button>
                    )}
                    {!closed && p.custom ? (
                      <button
                        type="button"
                        className="em-b sm ghost"
                        data-remove-custom={p.id}
                        onClick={run(() => removeCustom(customShortId))}
                      >
                        {t("Delete")}
                      </button>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}

export function ChannelsPage({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, base, props } = desk;
  const config = useConfigState(props);
  const active = props.useEmbassy((s) => s.services ?? []);
  const switches = props.useEmbassy((s) => s.switches ?? NO_SWITCHES);
  const solaSwitch = switches.find((w) => w.id === "sola");
  const solaOn = solaSwitch ? solaSwitch.on : active.includes("sola");
  const channelCreds = config.providers.filter((p) => CHANNEL_PROVIDERS.has(p.id));

  return (
    <>
      <Head
        title={t("External Channels", { $ctx: "Embassy settings: channels for syncing outside events" })}
        sub={<span className="em-tag light">{t("One coordinator decides")}</span>}
      />
      <div className="em-set">
        <div className="em-stack">
          <Card
            title={t("Social Platform App Credentials")}
            right={
              <a className="em-more" href={`${base}/providers`}>
                {t("Configure", { $ctx: "providers link" })}
                <Ico name="right" size={15} />
              </a>
            }
          >
            <p className="em-quiet">
              {t(
                "Configure platform developer credentials in Third-Party Providers before connecting org accounts or enabling resident posting. Bluesky needs no app credentials.",
              )}
            </p>
            <ul className="em-rows">
              {channelCreds.map((p) => {
                const on = p.status !== "missing";
                return (
                  <li key={p.id}>
                    <span className="grow">
                      <b>{p.label}</b>
                      <span className="m">{t(p.summary)}</span>
                    </span>
                    <span className={`em-tag${on ? " on" : ""}`}>{on ? t("Configured") : t("Not configured")}</span>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card
            title={t("External Event Sync")}
            right={
              <a className="em-more" href={`${base}/capabilities`}>
                {t("Capabilities")}
                <Ico name="right" size={15} />
              </a>
            }
          >
            <ul className="em-rows">
              <li>
                <span className="grow">
                  <b>Social Layer</b>
                  <span className="m">{t("Sync public events with Social Layer (no key required)")}</span>
                </span>
                <span className={`em-tag${solaOn ? " on" : ""}`}>{solaOn ? t("On") : t("Off")}</span>
              </li>
            </ul>
          </Card>
        </div>
      </div>
      {props.renderSlot("embassy.channels", { sub: desk.c.id, city: desk.c.id, base })}
    </>
  );
}

export function ProviderKeySheet({
  t,
  props,
  provider,
  close,
}: {
  readonly t: T;
  readonly props: EmbassyProps;
  readonly provider: EmbassyProvider;
  readonly close: () => void;
}): ReactNode {
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const cityKey = provider.fields.some((f) => f.from === "city") || provider.from === "city";

  const persist = async (payload: Readonly<Record<string, string>>): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      if (props.setProviderCredentials) {
        await props.setProviderCredentials(provider.id, payload);
      } else if (provider.fields.length === 1 && provider.fields[0]?.name === "key" && provider.id !== "neynar") {
        await props.setKey(provider.id, payload.key ?? "");
      } else {
        const platform = provider.id === "neynar" ? "farcaster" : provider.id;
        const mapped = provider.id === "neynar" ? { apiKey: payload.key ?? "" } : payload;
        await props.setAppKeys(platform, mapped);
      }
      close();
    } catch (e) {
      setBusy(false);
      setErr(said(e));
    }
  };

  const onSave = async (): Promise<void> => {
    const entries = provider.fields.map((f) => [f.name, (values[f.name] ?? "").trim()] as const);
    const byName = new Map(entries);
    if (provider.id === "ins") {
      const nonEmpty = entries.filter(([, v]) => v !== "");
      if (nonEmpty.length === 0) {
        setErr(t("Paste the key first."));
        return;
      }
      const typedAppId = byName.get("appId") ?? "";
      const typedAppSecret = byName.get("appSecret") ?? "";
      const hadAppId = provider.fields.some((f) => f.name === "appId" && f.set);
      const hadAppSecret = provider.fields.some((f) => f.name === "appSecret" && f.set);
      if ((typedAppId !== "" && typedAppSecret === "" && !hadAppSecret) || (typedAppSecret !== "" && typedAppId === "" && !hadAppId)) {
        setErr(t("Paste the key first."));
        return;
      }
      if (nonEmpty.some(([, v]) => /^https?:/i.test(v))) {
        setErr(t("This doesn’t look like a {name} key.", { name: provider.label }));
        return;
      }
      await persist(Object.fromEntries(nonEmpty));
      return;
    }
    if (entries.some(([, v]) => !v)) {
      setErr(t("Paste the key first."));
      return;
    }
    if (entries.some(([, v]) => /^https?:/i.test(v))) {
      setErr(t("This doesn’t look like a {name} key.", { name: provider.label }));
      return;
    }
    await persist(Object.fromEntries(entries));
  };

  const onClear = async (): Promise<void> => {
    const cleared = Object.fromEntries(provider.fields.map((f) => [f.name, ""]));
    await persist(cleared);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t("{name} Credentials", { name: provider.label })}
      closeLabel={t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <p className="em-sheet-say">{t(provider.summary)}</p>
      {provider.powers.length > 0 ? (
        <p className="em-sheet-meta">{t("Powers: {list}", { list: provider.powers.map((c) => t(capabilityTitle(c))).join("、") })}</p>
      ) : null}
      {provider.fields.map((f) => (
        <div key={f.name} data-part={f.name}>
          <p className="em-sheet-meta">
            {f.label}
            {f.envName ? ` · ${f.envName}` : ""}
            {f.set ? ` · ${f.from === "city" ? t("City key") : t("Server key")}` : ""}
          </p>
          <input
            className="em-sheet-in em-app-in"
            type="password"
            placeholder={f.from === "city" ? t("Paste new key to replace") : t("Paste key")}
            autoComplete="off"
            spellCheck={false}
            aria-label={f.label}
            value={values[f.name] ?? ""}
            onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
          />
        </div>
      ))}
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void onSave()}>
          {t("Save", { $ctx: "Button: store the key on the server" })}
        </button>
        {cityKey ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={() => void onClear()}>
            {t("Remove", { $ctx: "Button: remove the key from the server" })}
          </button>
        ) : null}
        <button type="button" className="em-slink" data-close="" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
      <p className="em-sheet-meta">
        {t("Credentials are sent to {host} for residents of this city and are never returned to browsers", { host: props.host() })}
      </p>
    </Sheet>
  );
}

function modelSuggestionsFor(providerId: string, slot: AiSlot | "art" | "stt", routes: CityRoutes): readonly string[] {
  if (providerId.startsWith("custom:")) {
    const shortId = providerId.slice(7);
    return routes.customProviders.find((c) => c.id === shortId)?.models ?? [];
  }
  const meta = PROVIDER_BY_ID.get(providerId);
  if (!meta?.models) return [];
  if (slot === "art") return meta.models.art ?? [];
  if (slot === "stt") return meta.models.stt ?? [];
  if (slot === "vision") return meta.models.vision ?? [];
  if (slot === "writing") return meta.models.writing ?? meta.models.main ?? [];
  if (slot === "fast") return meta.models.fast ?? meta.models.main ?? [];
  return meta.models.main ?? [];
}

export function RouteSheet({
  t,
  props,
  state,
  close,
}: {
  readonly t: T;
  readonly props: EmbassyProps;
  readonly state: Embassy;
  readonly close: () => void;
}): ReactNode {
  const config = state.config ?? buildFallbackConfig(state.keys, state.apps ?? NO_APPS);
  const routes = config.routes;
  const aiProviders = config.providers.filter((p) => p.powers.includes("ai") || p.custom);
  const artProviders = config.providers.filter((p) => p.powers.includes("art"));
  const sttProviders = config.providers.filter((p) => p.powers.includes("stt"));

  const [mainProvider, setMainProvider] = useState(routes.ai.main.provider);
  const [mainModel, setMainModel] = useState(routes.ai.main.model);
  const [fbProvider, setFbProvider] = useState(routes.ai.fallbacks[0]?.provider ?? "");
  const [fbModel, setFbModel] = useState(routes.ai.fallbacks[0]?.model ?? "");
  const [profileForms, setProfileForms] = useState<Readonly<Record<AiCapabilityProfileId, ProfileForm>>>(() => {
    const out = {} as Record<AiCapabilityProfileId, ProfileForm>;
    for (const id of AI_CAPABILITY_PROFILE_IDS) out[id] = initialProfileForm(id, routes);
    return out;
  });
  const [fastCustom, setFastCustom] = useState(Boolean(routes.ai.fast));
  const [fastProvider, setFastProvider] = useState(routes.ai.fast?.provider ?? routes.ai.main.provider);
  const [fastModel, setFastModel] = useState(routes.ai.fast?.model ?? routes.ai.main.model);
  const [visionCustom, setVisionCustom] = useState(Boolean(routes.ai.vision));
  const [visionProvider, setVisionProvider] = useState(routes.ai.vision?.provider ?? "openrouter");
  const [visionModel, setVisionModel] = useState(routes.ai.vision?.model ?? "google/gemini-2.5-flash");
  const [artProvider, setArtProvider] = useState(routes.art.provider);
  const [artModel, setArtModel] = useState(routes.art.model);
  const [sttProvider, setSttProvider] = useState(routes.stt.provider);
  const [sttModel, setSttModel] = useState(routes.stt.model);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const changeProvider = (
    nextProvider: string,
    slot: AiSlot | "art" | "stt",
    setP: (v: string) => void,
    setM: (v: string) => void,
  ): void => {
    setP(nextProvider);
    const first = modelSuggestionsFor(nextProvider, slot, routes)[0];
    if (first) setM(first);
  };

  const patchProfile = (id: AiCapabilityProfileId, patch: Partial<ProfileForm>): void => {
    setProfileForms((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const toggleProfileCap = (id: AiCapabilityProfileId, cap: AiSubCapability): void => {
    const spec = AI_CAPABILITY_PROFILES[id];
    setProfileForms((prev) => {
      const form = prev[id];
      const caps = form.caps.includes(cap)
        ? form.caps.filter((c) => c !== cap)
        : spec.defaultUses.maxCapabilities.filter((c) => c === cap || form.caps.includes(c));
      return { ...prev, [id]: { ...form, caps } };
    });
  };

  const toggleProfilePlugin = (id: AiCapabilityProfileId, plugin: AiQueryablePlugin): void => {
    const spec = AI_CAPABILITY_PROFILES[id];
    setProfileForms((prev) => {
      const form = prev[id];
      const plugins = form.plugins.includes(plugin)
        ? form.plugins.filter((p) => p !== plugin)
        : spec.defaultUses.maxPlugins.filter((p) => p === plugin || form.plugins.includes(p));
      return { ...prev, [id]: { ...form, plugins } };
    });
  };

  const onSave = async (): Promise<void> => {
    if (!mainProvider || !mainModel.trim()) {
      setErr(t("Enter a main model name"));
      return;
    }
    const update: EmbassyRoutesUpdate = {
      aiMain: { provider: mainProvider, model: mainModel.trim(), ...(mainProvider === "openrouter" ? { zdr: true } : {}) },
      aiFallbacks:
        fbProvider && fbModel.trim()
          ? [{ provider: fbProvider, model: fbModel.trim(), ...(fbProvider === "openrouter" ? { zdr: true } : {}) }]
          : [],
      ...profileRouteUpdate(profileForms),
      ...(fastCustom && fastProvider && fastModel.trim()
        ? { aiFast: { provider: fastProvider, model: fastModel.trim(), ...(fastProvider === "openrouter" ? { zdr: true } : {}) } }
        : { clearAiFast: true }),
      ...(visionCustom && visionProvider && visionModel.trim()
        ? {
            aiVision: {
              provider: visionProvider,
              model: visionModel.trim(),
              ...(visionProvider === "openrouter" ? { zdr: true } : {}),
            },
          }
        : { clearAiVision: true }),
      ...(artProvider && artModel.trim() ? { art: { provider: artProvider, model: artModel.trim() } } : {}),
      ...(sttProvider && sttModel.trim() ? { stt: { provider: sttProvider, model: sttModel.trim() } } : {}),
      profiles: profilePolicyUpdate(profileForms),
    };
    setBusy(true);
    setErr("");
    try {
      if (props.setRoutes) await props.setRoutes(update);
      close();
    } catch (e) {
      setBusy(false);
      setErr(said(e));
    }
  };

  const optionLabel = (p: EmbassyProvider): string => `${p.label}${providerReady(p) ? "" : ` (${t("No key")})`}`;

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t("Edit Model Routing")}
      closeLabel={t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <div className="em-route-form">
        <div className="em-route-field">
          <p className="em-sheet-meta">{t("Main Model", { $ctx: "route form label" })}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("Main Provider")}
              data-route="main-provider"
              value={mainProvider}
              onChange={(e) => changeProvider(e.target.value, "main", setMainProvider, setMainModel)}
            >
              {aiProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            <input
              className="em-sheet-in"
              aria-label={t("Main Model Name")}
              data-route="main-model"
              list="em-models-main"
              value={mainModel}
              onChange={(e) => setMainModel(e.target.value)}
            />
            <datalist id="em-models-main">
              {modelSuggestionsFor(mainProvider, "main", routes).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <p className="em-route-full" title={`${mainProvider} · ${mainModel}`}>
              {`${(() => {
                const found = aiProviders.find((p) => p.id === mainProvider);
                return found ? optionLabel(found) : mainProvider;
              })()} · ${mainModel}`}
            </p>
          </div>
        </div>

        <div className="em-route-field">
          <p className="em-sheet-meta">{t("Primary Fallback")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("Fallback Provider")}
              data-route="fb-provider"
              title={fbProvider ? fbProvider : t("Auto-chain remaining configured providers")}
              value={fbProvider}
              onChange={(e) => changeProvider(e.target.value, "main", setFbProvider, setFbModel)}
            >
              <option value="">{t("Auto-chain remaining configured providers")}</option>
              {aiProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            {fbProvider ? (
              <input
                className="em-sheet-in"
                aria-label={t("Fallback Model Name")}
                data-route="fb-model"
                title={fbModel}
                value={fbModel}
                onChange={(e) => setFbModel(e.target.value)}
              />
            ) : null}
            <p className="em-route-full" title={fbProvider ? `${fbProvider} · ${fbModel}` : t("Auto-chain remaining configured providers")}>
              {fbProvider ? `${fbProvider} · ${fbModel}` : t("Auto-chain remaining configured providers")}
            </p>
          </div>
        </div>

        {AI_CAPABILITY_PROFILE_IDS.map((id) => {
          const spec = AI_CAPABILITY_PROFILES[id];
          const form = profileForms[id];
          const providerName = aiProviders.find((p) => p.id === form.provider);
          const providerText = providerName ? optionLabel(providerName) : form.provider;
          return (
            <div key={id} className="em-route-field" data-profile-policy={id}>
              <p className="em-sheet-meta">{t(spec.title)}</p>
              <label className="em-route-check">
                <input
                  type="checkbox"
                  data-route={`${id}-pin`}
                  checked={form.pin}
                  onChange={(e) => patchProfile(id, { pin: e.target.checked })}
                />
                <span>{t("Pin a dedicated model")}</span>
              </label>
              {form.pin ? (
                <div className="em-route-pair">
                  <select
                    className="em-sheet-in"
                    aria-label={t("{profile} provider", { profile: spec.title })}
                    data-route={`${id}-provider`}
                    title={providerText}
                    value={form.provider}
                    onChange={(e) => {
                      const nextProvider = e.target.value;
                      const first = modelSuggestionsFor(nextProvider, spec.slot, routes)[0];
                      patchProfile(id, { provider: nextProvider, ...(first ? { model: first } : {}) });
                    }}
                  >
                    {aiProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {optionLabel(p)}
                      </option>
                    ))}
                  </select>
                  <input
                    className="em-sheet-in"
                    aria-label={t("{profile} model", { profile: spec.title })}
                    data-route={`${id}-model`}
                    title={form.model}
                    list={`em-models-${id}`}
                    value={form.model}
                    onChange={(e) => patchProfile(id, { model: e.target.value })}
                  />
                  <datalist id={`em-models-${id}`}>
                    {modelSuggestionsFor(form.provider, spec.slot, routes).map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <p className="em-route-full" title={`${providerText} · ${form.model}`}>
                    {`${providerText} · ${form.model}`}
                  </p>
                </div>
              ) : null}
              <div className="em-route-pair">
                <select
                  className="em-sheet-in"
                  aria-label={t("{profile} access", { profile: spec.title })}
                  data-route={`${id}-who`}
                  value={form.who}
                  onChange={(e) => patchProfile(id, { who: e.target.value as AiAccessStanding })}
                >
                  <option value="resident">{t("Residents")}</option>
                  <option value="curator">{t("Curators")}</option>
                  <option value="coordinator">{t("Coordinators")}</option>
                </select>
                <label className="em-route-check">
                  <input
                    type="checkbox"
                    data-route={`${id}-think`}
                    checked={form.think}
                    onChange={(e) => patchProfile(id, { think: e.target.checked })}
                  />
                  <span>{t("Extended Thinking")}</span>
                </label>
              </div>
              <fieldset className="em-chips em-cap-toggles" aria-label={t("{profile} capabilities", { profile: spec.title })}>
                {spec.defaultUses.maxCapabilities.map((cap) => {
                  const activeCap = form.caps.includes(cap);
                  return (
                    <button
                      key={cap}
                      type="button"
                      data-profile-cap={`${id}:${cap}`}
                      aria-pressed={activeCap}
                      className={`em-chip${activeCap ? " on" : ""}`}
                      onClick={() => toggleProfileCap(id, cap)}
                    >
                      {subCapabilityLabel(t, cap)}
                    </button>
                  );
                })}
              </fieldset>
              <fieldset className="em-chips em-cap-toggles" aria-label={t("{profile} data access", { profile: spec.title })}>
                {spec.defaultUses.maxPlugins.map((pl) => {
                  const activePl = form.plugins.includes(pl);
                  return (
                    <button
                      key={pl}
                      type="button"
                      data-profile-plugin={`${id}:${pl}`}
                      aria-pressed={activePl}
                      className={`em-chip${activePl ? " on" : ""}`}
                      onClick={() => toggleProfilePlugin(id, pl)}
                    >
                      {pluginDomainLabel(t, pl)}
                    </button>
                  );
                })}
              </fieldset>
            </div>
          );
        })}

        <div className="em-route-field">
          <label className="em-route-check">
            <input type="checkbox" checked={fastCustom} onChange={(e) => setFastCustom(e.target.checked)} />
            <span>{t("Pin a dedicated fast/batch model (auto-chains from main by default)")}</span>
          </label>
          {fastCustom ? (
            <div className="em-route-pair">
              <select
                className="em-sheet-in"
                aria-label={t("Fast Slot Provider")}
                value={fastProvider}
                onChange={(e) => changeProvider(e.target.value, "fast", setFastProvider, setFastModel)}
              >
                {aiProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {optionLabel(p)}
                  </option>
                ))}
              </select>
              <input
                className="em-sheet-in"
                aria-label={t("Fast Slot Model Name")}
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
              />
            </div>
          ) : null}
        </div>

        <div className="em-route-field">
          <label className="em-route-check">
            <input type="checkbox" checked={visionCustom} onChange={(e) => setVisionCustom(e.target.checked)} />
            <span>{t("Pin a dedicated vision model (skips text-only models by default)")}</span>
          </label>
          {visionCustom ? (
            <div className="em-route-pair">
              <select
                className="em-sheet-in"
                aria-label={t("Vision Slot Provider")}
                value={visionProvider}
                onChange={(e) => changeProvider(e.target.value, "vision", setVisionProvider, setVisionModel)}
              >
                {aiProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {optionLabel(p)}
                  </option>
                ))}
              </select>
              <input
                className="em-sheet-in"
                aria-label={t("Vision Slot Model Name")}
                value={visionModel}
                onChange={(e) => setVisionModel(e.target.value)}
              />
            </div>
          ) : null}
        </div>

        <div className="em-route-field">
          <p className="em-sheet-meta">{t("Image Generation (Art)")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("Image Provider")}
              value={artProvider}
              onChange={(e) => changeProvider(e.target.value, "art", setArtProvider, setArtModel)}
            >
              {artProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            <input className="em-sheet-in" aria-label={t("Image Model")} value={artModel} onChange={(e) => setArtModel(e.target.value)} />
          </div>
        </div>

        <div className="em-route-field">
          <p className="em-sheet-meta">{t("Speech-to-Text (STT)")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("STT Provider")}
              value={sttProvider}
              onChange={(e) => changeProvider(e.target.value, "stt", setSttProvider, setSttModel)}
            >
              {sttProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            <input className="em-sheet-in" aria-label={t("STT Model")} value={sttModel} onChange={(e) => setSttModel(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void onSave()}>
          {t("Save Routing")}
        </button>
        <button type="button" className="em-slink" data-close="" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
    </Sheet>
  );
}

export function CustomProviderSheet({
  t,
  props,
  close,
}: {
  readonly t: T;
  readonly props: EmbassyProps;
  readonly close: () => void;
}): ReactNode {
  const [id, setId] = useState("");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [modelsText, setModelsText] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const onSave = async (): Promise<void> => {
    const cleanId = id.trim().toLowerCase();
    const cleanUrl = baseUrl.trim();
    const models = modelsText
      .split(/[,，\n]/)
      .map((m) => m.trim())
      .filter(Boolean);
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(cleanId)) {
      setErr(t("Endpoint ID must use lowercase letters, digits, or hyphens (e.g. ollama-lan)"));
      return;
    }
    if (!/^https?:\/\//i.test(cleanUrl)) {
      setErr(t("Base URL must start with http:// or https://"));
      return;
    }
    if (models.length === 0) {
      setErr(t("Enter at least one model name"));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      if (props.saveCustomProvider) {
        await props.saveCustomProvider({
          id: cleanId,
          label: label.trim() || cleanId,
          baseUrl: cleanUrl,
          models,
          ...(key.trim() ? { key: key.trim() } : {}),
        });
      }
      close();
    } catch (e) {
      setBusy(false);
      setErr(said(e));
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t("Add Custom OpenAI-Compatible Endpoint")}
      closeLabel={t("Close")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <p className="em-sheet-say">
        {t("Supports self-hosted Ollama, vLLM, LiteLLM, or private API gateways. Selectable in Capabilities & Routing once saved.")}
      </p>
      <p className="em-sheet-meta">{t("Endpoint ID")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-id=""
        placeholder="ollama-lan"
        autoComplete="off"
        value={id}
        onChange={(e) => setId(e.target.value)}
      />
      <p className="em-sheet-meta">{t("Display Name")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-label=""
        placeholder={t("City LAN Ollama")}
        autoComplete="off"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <p className="em-sheet-meta">{t("OpenAI-Compatible Base URL")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-url=""
        placeholder="http://127.0.0.1:11434/v1"
        autoComplete="off"
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
      />
      <p className="em-sheet-meta">{t("Models (comma-separated)")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-models=""
        placeholder="qwen3:32b, llama3.3"
        autoComplete="off"
        value={modelsText}
        onChange={(e) => setModelsText(e.target.value)}
      />
      <p className="em-sheet-meta">{t("API Key (optional for unauthenticated local endpoints)")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-key=""
        type="password"
        placeholder={t("Optional")}
        autoComplete="off"
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void onSave()}>
          {t("Add Endpoint")}
        </button>
        <button type="button" className="em-slink" data-close="" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
    </Sheet>
  );
}
