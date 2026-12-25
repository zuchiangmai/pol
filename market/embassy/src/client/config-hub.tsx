import {
  CAPABILITY_BY_ID,
  CAPABILITY_CATALOG,
  defaultCityRoutes,
  PROVIDER_CATALOG,
  resolveAiChain,
  resolveArtChain,
  resolveSttChain,
  SERVICE_CATEGORIES,
  type ServiceCategory,
} from "@pol/svc-kit/catalog";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useMemo } from "react";
import type { Embassy, EmbassyAppKey, EmbassyConfigState, EmbassyKey, EmbassyProvider, EmbassySwitch } from "../model.ts";
import { formatTarget, providerLabel, providerReady } from "./model-settings.ts";
import { ModelsPage } from "./models.tsx";
import { Card, Head, Ico } from "./parts.tsx";
import { ProvidersPage } from "./providers.tsx";
import type { Desk, EmbassyProps } from "./types.ts";

const SEP = " · ";
const NO_APPS: NonNullable<Embassy["apps"]> = {};
const NO_SWITCHES: readonly EmbassySwitch[] = [];
const CHANNEL_PROVIDERS = new Set(["x", "ins", "fb", "threads", "neynar"]);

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

export function ConfigPage({ desk, section }: { readonly desk: Desk; readonly section: string }): ReactNode {
  const { t, props, base } = desk;
  const config = useConfigState(props);
  const tabs = [
    { key: "models", title: t("Models") },
    { key: "providers", title: t("API Services") },
    { key: "capabilities", title: t("Service Switches") },
  ];
  return (
    <>
      <nav className="em-setup-tabs" aria-label={t("Models & Services")}>
        {tabs.map((tab) => (
          <a key={tab.key} aria-current={section === tab.key ? "page" : undefined} href={`${base}/${tab.key}`}>
            {tab.title}
          </a>
        ))}
      </nav>
      {section === "models" ? (
        <ModelsPage desk={desk} />
      ) : section === "providers" ? (
        <ProvidersPage desk={desk} config={config} />
      ) : (
        <CapabilitiesPage desk={desk} config={config} />
      )}
    </>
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

function CapabilitiesPage({ desk, config }: { readonly desk: Desk; readonly config: EmbassyConfigState }): ReactNode {
  const { t, base, props, run, open, closed } = desk;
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
    <div className="em-stack">
      <div className="em-service-tools">
        <select
          className="em-sheet-in"
          value={cat}
          aria-label={t("Filter by capability domain")}
          onChange={(event) => props.actions.setCapabilityCategory(event.target.value)}
        >
          <option value="">{t("All Services")}</option>
          {SERVICE_CATEGORIES.filter((group) => allCapabilities.some((cap) => cap.category === group.id)).map((group) => (
            <option key={group.id} value={group.id}>
              {t(group.title)}
            </option>
          ))}
        </select>
        <span className="em-quiet">
          {t("{on} / {total} capabilities enabled", {
            on: allCapabilities.filter((cap) => isOn(cap.id)).length,
            total: allCapabilities.length,
          })}
        </span>
      </div>
      <div className="em-cap-grid">
        {visibleCategories.map((group) => {
          const items = allCapabilities.filter((c) => c.category === group.id);
          const onInGroup = items.filter((c) => isOn(c.id)).length;
          return (
            <Card key={group.id} title={t(group.title)} right={<span className="em-cnt">{`${onInGroup} / ${items.length}`}</span>}>
              <ul className="em-rows em-svcs">
                {items.map((cap) => {
                  const on = isOn(cap.id);
                  const title = cap.id === "social" ? t("Social Publishing") : t(cap.title);
                  const own = offered.get(cap.id);
                  const readyProviders = readyByCapability.get(cap.id) ?? [];
                  return (
                    <li key={cap.id} data-svc={cap.id}>
                      <span className="grow">
                        <span className="em-cap-head">
                          <b>{title}</b>
                          {cap.consumers.length > 0 ? (
                            <span className="em-caps">
                              {cap.consumers.map((app) => (
                                <i key={app}>{t(app)}</i>
                              ))}
                            </span>
                          ) : null}
                        </span>
                        {cap.id === "demos" ? <span className="m">{t(cap.summary)}</span> : null}
                        {cap.id === "demos" ? (
                          on ? (
                            <AssistantDetails desk={desk} />
                          ) : own && !closed ? (
                            <span className="m em-key-facts">{t("Off")}</span>
                          ) : null
                        ) : (
                          <span className="m em-key-facts">
                            {cap.providers.length > 0 ? (
                              readyProviders.length > 0 ? (
                                t("API services · {list}", { list: readyProviders.map((p) => p.label).join(SEP) })
                              ) : cap.keyless ? (
                                t("Public sources work without a key.")
                              ) : (
                                <>
                                  {`${t("Key Required")} · `}
                                  <a className="em-inline-link" href={`${base}/providers`}>
                                    {t("Configure")}
                                  </a>
                                </>
                              )
                            ) : (
                              t("No API key needed")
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
                          aria-label={title}
                          data-switch={cap.id}
                          onCheckedChange={(next) =>
                            next ? void run(() => props.setService(cap.id, true))() : open({ kind: "service", id: cap.id })
                          }
                        />
                      ) : (
                        <span className={`em-tag${on ? " on" : ""}`}>
                          {on ? t("On") : !own && cap.id === "demos" ? t("Unverified") : t("Off")}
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
                "Set up app credentials in API Services before connecting accounts or enabling resident posting. Bluesky needs no credentials.",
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
                {t("Service Switches")}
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
