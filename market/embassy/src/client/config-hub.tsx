import {
  CAPABILITY_BY_ID,
  CAPABILITY_CATALOG,
  type CityRoutes,
  defaultCityRoutes,
  type ModelTarget,
  PROVIDER_BY_ID,
  PROVIDER_CATALOG,
  PROVIDER_CATEGORIES,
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
import type { Desk, EmbassyProps, T } from "./face.ts";
import { Card, Head, Ico, keyMark } from "./parts.tsx";

const SEP = " · ";
const NO_APPS: NonNullable<Embassy["apps"]> = {};
const NO_SWITCHES: readonly EmbassySwitch[] = [];
const TONE: Readonly<Record<string, string>> = { ok: " on", low: " warn", empty: " seal", invalid: " seal" };
const CHANNEL_PROVIDERS = new Set(["x", "ins", "fb", "neynar"]);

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
        <span className={`em-tag${primary ? " on" : " warn"}`}>{configured ? t("指定") : t("自动顺延")}</span>
      </div>
      {primary ? (
        <p className="em-route-val">{formatTarget(providers, primary)}</p>
      ) : (
        <p className="em-route-val miss">
          {t("未就绪 · ")}
          <a href={`${base}/providers`}>{t("配置服务商密钥")}</a>
        </p>
      )}
      <p className="em-route-meta">
        {backups.length > 0 ? t("备用：{list}", { list: backups.map((b) => formatTarget(providers, b)).join(" → ") }) : hint}
      </p>
    </div>
  );
}

/** Embassy Configuration page 1: Capabilities & Multi-Model Routing (`/embassy/capabilities`). */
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
        title={t("能力与路由", { $ctx: "Embassy settings page one: switches for this city's services and multi-model routing policy" })}
        sub={t("已启用 {on} / {total} 项能力", { on: enabledCount, total: allCapabilities.length })}
      >
        {closed ? null : (
          <button type="button" className="em-b primary" data-edit-routes="" onClick={() => open({ kind: "routes" })}>
            <Ico name="sliders" size={17} />
            {t("调整路由")}
          </button>
        )}
      </Head>

      <div className="em-stack">
        <Card
          title={t("模型路由策略")}
          right={
            <a className="em-more" href={`${base}/providers`}>
              {t("管理第三方服务")}
              <Ico name="right" size={15} />
            </a>
          }
        >
          <p className="em-quiet em-route-lead">
            {t("只需配置任意一家服务商密钥即可工作；快速批处理与视觉理解默认跟随主模型顺延，调用遇到限流或故障时自动切换备用模型。")}
          </p>
          <div className="em-route-grid" data-routes-summary="">
            <RouteSlot
              t={t}
              label={t("主对话模型")}
              hint={t("观点归纳、议题分析与主推理")}
              configured={config.routes.ai.main}
              chain={config.resolved.aiMain}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("快速与批处理")}
              hint={t("ZuTalk 翻译、标题提炼与回声相关性判定")}
              configured={config.routes.ai.fast}
              chain={config.resolved.aiFast}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("视觉理解")}
              hint={t("海报识别与图文多模态分析")}
              configured={config.routes.ai.vision}
              chain={config.resolved.aiVision}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("图像创作")}
              hint={t("活动纪念章与视觉配图生成")}
              configured={config.routes.art}
              chain={config.resolved.art}
              providers={config.providers}
              base={base}
            />
            <RouteSlot
              t={t}
              label={t("语音转写")}
              hint={t("活动录音异步转写与说话人分离")}
              configured={config.routes.stt}
              chain={config.resolved.stt}
              providers={config.providers}
              base={base}
            />
          </div>
        </Card>

        <div className="em-tools">
          <div className="em-chips" role="tablist" aria-label={t("按能力域筛选")}>
            <button type="button" className={`em-chip${cat === "" ? " on" : ""}`} onClick={() => props.actions.setCapabilityCategory("")}>
              {t("全部")}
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
                          <span className="m em-key-facts">
                            {cap.providers.length > 0 ? (
                              readyProviders.length > 0 ? (
                                t("已接入：{list}", { list: readyProviders.map((p) => p.label).join("、") })
                              ) : cap.keyless ? (
                                t("开放源免密钥可用；配置第三方服务商可解锁更多渠道")
                              ) : (
                                <>
                                  {t("尚未配置对应服务商密钥 · ")}
                                  <a className="em-inline-link" href={`${base}/providers`}>
                                    {t("前往配置")}
                                  </a>
                                </>
                              )
                            ) : (
                              t("主机内建能力 · 免外部密钥")
                            )}
                          </span>
                          {own ? null : (
                            <span className="m em-key-facts" data-fixed="">
                              {t("由服务器运营者决定", {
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
                          <span className={`em-tag${on ? " on" : ""}`}>{on ? t("已启用") : t("未启用")}</span>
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

/** Embassy Configuration page 2: Categorized Third-Party Providers Hub (`/embassy/providers`). */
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
        title={t("第三方服务", {
          $ctx: "Embassy settings page two: all third-party provider keys and custom endpoints, managed by category",
        })}
        sub={t("已配置 {ready} / {total} 家服务商", { ready: configuredCount, total: config.providers.length })}
      >
        {closed ? null : (
          <button type="button" className="em-b primary" data-add-custom="" onClick={() => open({ kind: "customProvider" })}>
            <Ico name="plus" size={17} />
            {t("添加自定义端点")}
          </button>
        )}
      </Head>

      <div className="em-tools">
        <label className="em-search">
          <Ico name="search" size={17} />
          <input
            type="search"
            value={query}
            placeholder={t("搜索服务商、能力或环境变量…")}
            aria-label={t("搜索第三方服务商")}
            onChange={(e) => props.actions.setProviderQuery(e.target.value)}
          />
        </label>
        <div className="em-chips" role="tablist" aria-label={t("按服务商类别筛选")}>
          <button type="button" className={`em-chip${cat === "" ? " on" : ""}`} onClick={() => props.actions.setProviderCategory("")}>
            {t("全部")}
            <i>{config.providers.length}</i>
          </button>
          <button
            type="button"
            className={`em-chip${cat === "configured" ? " on" : ""}`}
            onClick={() => props.actions.setProviderCategory("configured")}
          >
            {t("已配置")}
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
          <p className="em-quiet">{t("没有匹配的第三方服务商。你可以清空筛选条件，或添加自定义的 OpenAI 兼容端点。")}</p>
        ) : (
          <ul className="em-rows em-keys em-providers">
            {filtered.map((p) => {
              const on = p.status !== "missing";
              const st = on ? p.status : "";
              const meta = PROVIDER_BY_ID.get(p.id);
              const canProbe = on && (meta?.probeSupported === true || p.custom);
              const busy = probing.has(p.id);
              const from = on ? (p.from === "city" ? t("本城密钥") : p.from === "host" ? t("主机密钥") : "") : "";
              const bal = on && p.balance ? t("余额 {amount}", { amount: p.currency ? `${p.currency} ${p.balance}` : p.balance }) : "";
              const checked = on && p.at ? t("检测于 {time}", { time: fmt.stamp(p.at) }) : "";
              const endpoint = p.custom ? hostOf(p.baseUrl) : "";
              const facts = [from, endpoint, bal, checked].filter(Boolean).join(SEP);
              const customShortId = p.custom && p.id.startsWith("custom:") ? p.id.slice(7) : p.id;
              return (
                <li key={p.id} data-provider={p.id} data-key={p.id}>
                  <span className="grow">
                    <span className="em-prov-title">
                      <b>{p.label}</b>
                      <span className="em-cat-badge">{t(categoryTitle(p.category))}</span>
                      {p.custom ? <span className="em-tag light">{t("自定义")}</span> : null}
                    </span>
                    <span className="m em-prov-desc">{p.custom && p.baseUrl ? `${p.summary} · ${p.baseUrl}` : t(p.summary)}</span>
                    {p.powers.length > 0 ? (
                      <span className="em-powers">
                        <span>{t("供能")}</span>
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
                      {!on ? t("未配置", { $ctx: "Key status" }) : st ? keyMark(t, st) : t("已配置", { $ctx: "Key status" })}
                    </span>
                    {canProbe ? (
                      <button type="button" className="em-b sm ghost" disabled={busy} data-probe="" onClick={run(() => probe(p.id))}>
                        {busy
                          ? t("检测中", { $ctx: "Button: the server is checking this API key" })
                          : t("检测", {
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
                        {on ? t("更换", { $ctx: "Button: swap in a different key" }) : t("配置", { $ctx: "Button: set up a key" })}
                      </button>
                    )}
                    {!closed && p.custom ? (
                      <button
                        type="button"
                        className="em-b sm ghost"
                        data-remove-custom={p.id}
                        onClick={run(() => removeCustom(customShortId))}
                      >
                        {t("删除")}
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

/** Embassy Configuration page 3: External Channels (`/embassy/channels`); the city's social accounts live on `/embassy/social`. */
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
        title={t("外部通道", { $ctx: "Embassy settings: channels for syncing outside events" })}
        sub={<span className="em-tag light">{t("一位协调者即可")}</span>}
      />
      <div className="em-set">
        <div className="em-stack">
          <Card
            title={t("社交平台应用凭据")}
            right={
              <a className="em-more" href={`${base}/providers`}>
                {t("去配置")}
                <Ico name="right" size={15} />
              </a>
            }
          >
            <p className="em-quiet">
              {t("绑定组织账号或允许居民发帖前，需先在「第三方服务」配置对应平台的开发者凭据。Bluesky 无需额外应用凭据。")}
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
                    <span className={`em-tag${on ? " on" : ""}`}>{on ? t("已配置") : t("未配置")}</span>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card
            title={t("外部活动同步")}
            right={
              <a className="em-more" href={`${base}/capabilities`}>
                {t("能力开关")}
                <Ico name="right" size={15} />
              </a>
            }
          >
            <ul className="em-rows">
              <li>
                <span className="grow">
                  <b>Social Layer</b>
                  <span className="m">{t("与 Social Layer 双向同步公开活动（免密钥）")}</span>
                </span>
                <span className={`em-tag${solaOn ? " on" : ""}`}>{solaOn ? t("已启用") : t("未启用")}</span>
              </li>
            </ul>
          </Card>
        </div>
      </div>
      {props.renderSlot("embassy.channels", { sub: desk.c.id, city: desk.c.id, base })}
    </>
  );
}

/** Unified credential drawer for any built-in single-key, multi-field OAuth, or custom provider. */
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
        setErr(t("请先粘贴密钥"));
        return;
      }
      const typedAppId = byName.get("appId") ?? "";
      const typedAppSecret = byName.get("appSecret") ?? "";
      const hadAppId = provider.fields.some((f) => f.name === "appId" && f.set);
      const hadAppSecret = provider.fields.some((f) => f.name === "appSecret" && f.set);
      if ((typedAppId !== "" && typedAppSecret === "" && !hadAppSecret) || (typedAppSecret !== "" && typedAppId === "" && !hadAppId)) {
        setErr(t("请先粘贴密钥"));
        return;
      }
      if (nonEmpty.some(([, v]) => /^https?:/i.test(v))) {
        setErr(t("密钥格式与 {name} 不符", { name: provider.label }));
        return;
      }
      await persist(Object.fromEntries(nonEmpty));
      return;
    }
    if (entries.some(([, v]) => !v)) {
      setErr(t("请先粘贴密钥"));
      return;
    }
    if (entries.some(([, v]) => /^https?:/i.test(v))) {
      setErr(t("密钥格式与 {name} 不符", { name: provider.label }));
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
      title={t("{name} 凭据配置", { name: provider.label })}
      closeLabel={t("关闭")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <p className="em-sheet-say">{t(provider.summary)}</p>
      {provider.powers.length > 0 ? (
        <p className="em-sheet-meta">{t("影响能力：{list}", { list: provider.powers.map((c) => t(capabilityTitle(c))).join("、") })}</p>
      ) : null}
      {provider.fields.map((f) => (
        <div key={f.name} data-part={f.name}>
          <p className="em-sheet-meta">
            {f.label}
            {f.envName ? ` · ${f.envName}` : ""}
            {f.set ? ` · ${f.from === "city" ? t("本城密钥") : t("主机密钥")}` : ""}
          </p>
          <input
            className="em-sheet-in em-app-in"
            type="password"
            placeholder={f.from === "city" ? t("粘贴新密钥以替换") : t("粘贴密钥")}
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
          {t("保存", { $ctx: "Button: store the key on the server" })}
        </button>
        {cityKey ? (
          <button type="button" className="em-slink danger" data-clear="" disabled={busy} onClick={() => void onClear()}>
            {t("移除", { $ctx: "Button: remove the key from the server" })}
          </button>
        ) : null}
        <button type="button" className="em-slink" data-close="" onClick={close}>
          {t("取消")}
        </button>
      </div>
      <p className="em-sheet-meta">{t("密钥将提交至 {host}，仅供本城居民使用，不会下发给浏览器", { host: props.host() })}</p>
    </Sheet>
  );
}

function modelSuggestionsFor(providerId: string, slot: "main" | "fast" | "vision" | "art" | "stt", routes: CityRoutes): readonly string[] {
  if (providerId.startsWith("custom:")) {
    const shortId = providerId.slice(7);
    return routes.customProviders.find((c) => c.id === shortId)?.models ?? [];
  }
  const meta = PROVIDER_BY_ID.get(providerId);
  if (!meta?.models) return [];
  if (slot === "art") return meta.models.art ?? [];
  if (slot === "stt") return meta.models.stt ?? [];
  if (slot === "vision") return meta.models.vision ?? [];
  if (slot === "fast") return meta.models.fast ?? meta.models.main ?? [];
  return meta.models.main ?? [];
}

/** Multi-model routing configuration drawer (`Main + Auxiliary Auto-Chain + Fallbacks`). */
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
    slot: "main" | "fast" | "vision" | "art" | "stt",
    setP: (v: string) => void,
    setM: (v: string) => void,
  ): void => {
    setP(nextProvider);
    const first = modelSuggestionsFor(nextProvider, slot, routes)[0];
    if (first) setM(first);
  };

  const onSave = async (): Promise<void> => {
    if (!mainProvider || !mainModel.trim()) {
      setErr(t("请填写主模型名称"));
      return;
    }
    const update: EmbassyRoutesUpdate = {
      aiMain: { provider: mainProvider, model: mainModel.trim(), ...(mainProvider === "openrouter" ? { zdr: true } : {}) },
      aiFallbacks:
        fbProvider && fbModel.trim()
          ? [{ provider: fbProvider, model: fbModel.trim(), ...(fbProvider === "openrouter" ? { zdr: true } : {}) }]
          : [],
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

  const optionLabel = (p: EmbassyProvider): string => `${p.label}${providerReady(p) ? "" : ` (${t("未配密钥")})`}`;

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t("调整模型路由策略")}
      closeLabel={t("关闭")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <div className="em-route-form">
        <div className="em-route-field">
          <p className="em-sheet-meta">{t("主对话模型 (Main)")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("主对话服务商")}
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
              aria-label={t("主对话模型名称")}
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
          </div>
        </div>

        <div className="em-route-field">
          <p className="em-sheet-meta">{t("首选备用故障转移 (Fallback)")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("备用服务商")}
              data-route="fb-provider"
              value={fbProvider}
              onChange={(e) => changeProvider(e.target.value, "main", setFbProvider, setFbModel)}
            >
              <option value="">{t("自动顺延已配服务商")}</option>
              {aiProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            {fbProvider ? (
              <input
                className="em-sheet-in"
                aria-label={t("备用模型名称")}
                data-route="fb-model"
                value={fbModel}
                onChange={(e) => setFbModel(e.target.value)}
              />
            ) : null}
          </div>
        </div>

        <div className="em-route-field">
          <label className="em-route-check">
            <input type="checkbox" checked={fastCustom} onChange={(e) => setFastCustom(e.target.checked)} />
            <span>{t("为快速批处理与翻译单独指定模型（默认跟随主模型）")}</span>
          </label>
          {fastCustom ? (
            <div className="em-route-pair">
              <select
                className="em-sheet-in"
                aria-label={t("快速槽位服务商")}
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
                aria-label={t("快速槽位模型名称")}
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
              />
            </div>
          ) : null}
        </div>

        <div className="em-route-field">
          <label className="em-route-check">
            <input type="checkbox" checked={visionCustom} onChange={(e) => setVisionCustom(e.target.checked)} />
            <span>{t("为视觉理解单独指定模型（默认自动跳过纯文本模型）")}</span>
          </label>
          {visionCustom ? (
            <div className="em-route-pair">
              <select
                className="em-sheet-in"
                aria-label={t("视觉槽位服务商")}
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
                aria-label={t("视觉槽位模型名称")}
                value={visionModel}
                onChange={(e) => setVisionModel(e.target.value)}
              />
            </div>
          ) : null}
        </div>

        <div className="em-route-field">
          <p className="em-sheet-meta">{t("图像创作 (Art)")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("图像创作服务商")}
              value={artProvider}
              onChange={(e) => changeProvider(e.target.value, "art", setArtProvider, setArtModel)}
            >
              {artProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            <input className="em-sheet-in" aria-label={t("图像创作模型")} value={artModel} onChange={(e) => setArtModel(e.target.value)} />
          </div>
        </div>

        <div className="em-route-field">
          <p className="em-sheet-meta">{t("语音转写 (STT)")}</p>
          <div className="em-route-pair">
            <select
              className="em-sheet-in"
              aria-label={t("语音转写服务商")}
              value={sttProvider}
              onChange={(e) => changeProvider(e.target.value, "stt", setSttProvider, setSttModel)}
            >
              {sttProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {optionLabel(p)}
                </option>
              ))}
            </select>
            <input className="em-sheet-in" aria-label={t("语音转写模型")} value={sttModel} onChange={(e) => setSttModel(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void onSave()}>
          {t("保存路由")}
        </button>
        <button type="button" className="em-slink" data-close="" onClick={close}>
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}

/** Drawer for adding a custom OpenAI-compatible provider endpoint (Ollama, vLLM, LiteLLM, self-hosted gateway). */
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
      setErr(t("端点标识需为小写字母、数字或连字符（如 ollama-lan）"));
      return;
    }
    if (!/^https?:\/\//i.test(cleanUrl)) {
      setErr(t("接口地址需以 http:// 或 https:// 开头"));
      return;
    }
    if (models.length === 0) {
      setErr(t("请至少填写一个模型名称"));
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
      title={t("添加自定义 OpenAI 兼容端点")}
      closeLabel={t("关闭")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="em-sheet"
    >
      <p className="em-sheet-say">
        {t("支持自建 Ollama、vLLM、LiteLLM 或私有 API 网关，保存后可在「能力与路由」中选为主模型或备用模型。")}
      </p>
      <p className="em-sheet-meta">{t("端点标识")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-id=""
        placeholder="ollama-lan"
        autoComplete="off"
        value={id}
        onChange={(e) => setId(e.target.value)}
      />
      <p className="em-sheet-meta">{t("显示名称")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-label=""
        placeholder={t("城邦内网 Ollama")}
        autoComplete="off"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <p className="em-sheet-meta">{t("OpenAI 兼容接口地址 (Base URL)")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-url=""
        placeholder="http://127.0.0.1:11434/v1"
        autoComplete="off"
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
      />
      <p className="em-sheet-meta">{t("可用模型列表（逗号分隔）")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-models=""
        placeholder="qwen3:32b, llama3.3"
        autoComplete="off"
        value={modelsText}
        onChange={(e) => setModelsText(e.target.value)}
      />
      <p className="em-sheet-meta">{t("API 密钥（选填；免鉴权本地端点可留空）")}</p>
      <input
        className="em-sheet-in em-app-in"
        data-custom-key=""
        type="password"
        placeholder={t("选填")}
        autoComplete="off"
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <div className="em-sheet-acts">
        <button type="button" className="em-sbtn primary" data-yes="" disabled={busy} onClick={() => void onSave()}>
          {t("添加端点")}
        </button>
        <button type="button" className="em-slink" data-close="" onClick={close}>
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}
