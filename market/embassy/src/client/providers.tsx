import { CAPABILITY_BY_ID, type CustomProviderDef, PROVIDER_BY_ID, PROVIDER_CATEGORIES } from "@pol/svc-kit/catalog";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { EmbassyConfigState, EmbassyProvider } from "../model.ts";
import { chainFor, GROUPS, modelSuggestionsFor, providerUses, slotName, supportsSlot, targetOf } from "./model-settings.ts";
import { Ico, keyMark } from "./parts.tsx";
import type { Desk, EmbassyProps, T } from "./types.ts";

const SEP = " · ";
function canCheck(provider: EmbassyProvider): boolean {
  return provider.custom || PROVIDER_BY_ID.get(provider.id)?.probeSupported === true;
}

function status(t: T, provider: EmbassyProvider): string {
  if (provider.status === "missing") return t("Not set up", { $ctx: "Key status" });
  if (provider.status === "ok" && !canCheck(provider)) return t("Configured");
  return keyMark(t, provider.status);
}

function fieldLabel(t: T, field: EmbassyProvider["fields"][number]): string {
  switch (field.name) {
    case "key":
      return t("API Key");
    case "appId":
      return t("App ID");
    case "appSecret":
      return t("App Secret");
    case "clientId":
      return t("Client ID");
    case "clientSecret":
      return t("Client Secret");
    case "configId":
      return t("Config ID");
    default:
      return field.label;
  }
}

function source(t: T, from: EmbassyProvider["from"]): string {
  return from === "city" ? t("City key") : from === "host" ? t("Server key") : "";
}

function powers(t: T, p: EmbassyProvider): string[] {
  return p.powers.map((id) => (id === "social" ? t("Social Publishing") : t(CAPABILITY_BY_ID.get(id)?.title ?? id)));
}

function matches(t: T, config: EmbassyConfigState, p: EmbassyProvider, query: string): boolean {
  if (!query) return true;
  const terms = [
    p.id,
    p.label,
    p.summary,
    p.baseUrl,
    ...p.powers,
    ...powers(t, p),
    ...p.fields.flatMap((f) => [fieldLabel(t, f), f.label, f.envName]),
  ];
  if (!p.custom) terms.push(t(p.summary));
  for (const slot of GROUPS.flat()) {
    if (slot === "fallbacks") {
      for (const item of config.routes.ai.fallbacks) if (item.provider === p.id) terms.push(slotName(t, slot), item.model);
    } else if (supportsSlot(p, slot)) {
      const target = targetOf(config.routes, slot);
      if (target?.provider === p.id) terms.push(target.model);
      terms.push(slotName(t, slot), ...modelSuggestionsFor(p.id, slot, config.routes));
      for (const item of chainFor(config, slot)) if (item.provider === p.id) terms.push(item.model);
    }
  }
  return terms.some((term) => term?.toLowerCase().includes(query));
}

function ProviderRow({ desk, config, provider: p }: { desk: Desk; config: EmbassyConfigState; provider: EmbassyProvider }) {
  const { t, props, closed, open } = desk;
  const [checking, setChecking] = useState(false);
  const probing = props.useProbing((ids) => ids.has(p.id));
  const ready = p.status !== "missing";
  const canProbe = !closed && ready && canCheck(p);
  const uses = providerUses(config, p.id);
  const summary = uses.length ? uses.map((slot) => slotName(t, slot)).join(SEP) : powers(t, p).join(SEP);
  const balance = ready && p.balance ? t("Balance: {amount}", { amount: p.currency ? `${p.currency} ${p.balance}` : p.balance }) : "";
  const checked = canCheck(p) && p.at && ready ? t("Checked {time}", { time: fmt.stamp(p.at) }) : "";
  const facts = [source(t, p.from), balance, checked].filter(Boolean).join(SEP);
  const busy = checking || probing;
  async function check() {
    if (busy) return;
    setChecking(true);
    try {
      if (props.probeProvider) await props.probeProvider(p.id);
      else await props.probeKey(p.id);
    } catch {
      props.toast(t("Couldn’t check {name}. Try again.", { name: p.label }), true);
    } finally {
      setChecking(false);
    }
  }
  return (
    <li data-provider={p.id} data-key={p.id} className="em-api-row">
      <div className="em-api-about">
        <div className="em-api-name">
          <b>{p.label}</b>
          <span
            className={`em-tag${p.status === "ok" && canCheck(p) ? " on" : p.status === "invalid" || p.status === "empty" ? " seal" : ""}`}
            data-state={p.status}
            aria-live="polite"
          >
            {busy ? t("Checking…", { $ctx: "Button: the server is checking this API key" }) : status(t, p)}
          </span>
        </div>
        {p.custom && <span>{p.baseUrl}</span>}
        {summary && <span>{uses.length ? t("Linked to {tasks}", { tasks: summary }) : summary}</span>}
        {facts && <span data-facts="">{facts}</span>}
      </div>
      {!closed && (
        <div className="em-api-actions">
          {canProbe && (
            <button
              type="button"
              className="em-b ghost"
              data-probe=""
              disabled={busy}
              onClick={() => void check()}
              aria-label={t("Check {name}", { name: p.label })}
            >
              {t("Check", { $ctx: "Button: have the server check right now whether this API key works and what balance remains" })}
            </button>
          )}
          {p.custom && (
            <button
              type="button"
              className="em-b ghost"
              aria-label={t("Edit {name}", { name: p.label })}
              data-edit-custom={p.id}
              disabled={busy}
              onClick={() => open({ kind: "customProvider", provider: p })}
            >
              {t("Edit Service")}
            </button>
          )}
          <button
            type="button"
            className="em-b"
            disabled={busy}
            aria-label={ready ? t("Manage {name} key", { name: p.label }) : t("Set Up {name}", { name: p.label })}
            data-config-provider={p.id}
            onClick={() => open({ kind: "providerKey", provider: p })}
          >
            {ready ? t("Manage Key") : t("Set Up", { $ctx: "Button: set up a key" })}
          </button>
        </div>
      )}
    </li>
  );
}

export function ProvidersPage({ desk, config }: { readonly desk: Desk; readonly config: EmbassyConfigState }): ReactNode {
  const { t, props, closed, open } = desk;
  const available = props.useEmbassy((s) => !!s.config);
  const cat = props.useStore((s) => s.providerCategory);
  const query = props.useStore((s) => s.providerQuery);
  const needle = query.trim().toLowerCase();
  const category = (p: EmbassyProvider) =>
    !cat ||
    (cat === "configured"
      ? p.status !== "missing"
      : cat === "attention"
        ? p.status === "invalid" ||
          p.status === "unreachable" ||
          p.status === "empty" ||
          (p.status === "missing" && (p.custom || !!p.from || providerUses(config, p.id).length > 0))
        : cat === "custom"
          ? p.custom
          : p.category === cat || (cat === "voice" && p.powers.includes("stt")) || (cat === "ai" && p.powers.includes("ai")));
  const filtered = config.providers.filter((p) => category(p) && matches(t, config, p, needle));
  const groups = [
    { title: t("Added Services"), items: filtered.filter((p) => p.status !== "missing" || p.custom || p.from) },
    { title: t("Other Services"), items: filtered.filter((p) => p.status === "missing" && !p.custom && !p.from) },
  ];
  return (
    <>
      <div className="em-api-tools">
        <label className="em-search">
          <Ico name="search" size={18} />
          <input
            type="search"
            placeholder={t("Search services, tasks, or models")}
            aria-label={t("Search API Services")}
            value={query}
            onChange={(e) => props.actions.setProviderQuery(e.target.value)}
          />
        </label>
        <select
          className="em-sheet-in"
          data-provider-filter=""
          value={cat}
          aria-label={t("Filter by provider category")}
          onChange={(e) => props.actions.setProviderCategory(e.target.value)}
        >
          <option value="">{t("All")}</option>
          <option value="configured">{t("Configured")}</option>
          <option value="attention">{t("Needs Attention")}</option>
          <option value="custom">{t("Custom")}</option>
          {PROVIDER_CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {t(c.title)}
            </option>
          ))}
        </select>
        {!closed && available && props.saveCustomProvider && (
          <button type="button" className="em-b primary" data-add-custom="" onClick={() => open({ kind: "customProvider" })}>
            <Ico name="plus" size={17} />
            {t("Custom API")}
          </button>
        )}
      </div>
      {groups.map((g) =>
        g.items.length ? (
          <section key={g.title} className="em-api-group">
            <h2 className="em-setup-label">
              {g.title} <span>{g.items.length}</span>
            </h2>
            <ul className="em-setup-list">
              {g.items.map((p) => (
                <ProviderRow key={p.id} desk={desk} config={config} provider={p} />
              ))}
            </ul>
          </section>
        ) : null,
      )}
      {!filtered.length && (
        <div className="em-api-empty">
          <p>{t("No matching services.")}</p>
          <button
            type="button"
            className="em-b"
            onClick={() => {
              props.actions.setProviderQuery("");
              props.actions.setProviderCategory("");
            }}
          >
            {t("Clear Filters")}
          </button>
        </div>
      )}
    </>
  );
}

interface ProviderEditor {
  t: T;
  props: EmbassyProps;
  close: () => void;
}

function Impact({ t, config, id }: { t: T; config: EmbassyConfigState | undefined; id: string }) {
  const uses = config ? providerUses(config, id) : [];
  return uses.length ? (
    <p className="em-sheet-meta">{t("Linked to {tasks}", { tasks: uses.map((slot) => slotName(t, slot)).join(SEP) })}</p>
  ) : null;
}

export function ProviderKeySheet({ t, props, provider, close }: ProviderEditor & { provider: EmbassyProvider }): ReactNode {
  const config = props.useEmbassy((s) => s.config);
  const [removing, setRemoving] = useState(false);
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const live = config?.providers.find((item) => item.id === provider.id);
  const changed =
    !!config &&
    (!live ||
      live.from !== provider.from ||
      live.baseUrl !== provider.baseUrl ||
      live.fields.some(
        (field) => !provider.fields.some((old) => old.name === field.name && old.from === field.from && old.set === field.set),
      ));
  const cityKey = provider.fields.some((f) => f.from === "city") || provider.from === "city";

  const persist = async (payload: Readonly<Record<string, string>>): Promise<void> => {
    if (busy || changed) return;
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
      props.toast(removing ? t("City key removed.") : t("Credentials saved."));
      close();
    } catch {
      setBusy(false);
      setErr(t("Couldn’t save credentials. Try again."));
    }
  };

  const onSave = async (): Promise<void> => {
    const entries = provider.fields.map((f) => [f.name, (values[f.name] ?? "").trim()] as const);
    if (entries.some(([, value]) => value.length > 500 || /\s/.test(value))) {
      setErr(t("Keys can’t contain spaces or exceed 500 characters."));
      return;
    }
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
      title={removing ? t("Remove {name} credentials?", { name: provider.label }) : t("{name} Credentials", { name: provider.label })}
      closeLabel={t("Close")}
      closable={!busy}
      {...(changed ? { error: t("Settings changed. Reopen to see the latest values.") } : err ? { error: err } : {})}
      className="em-sheet em-setup-sheet"
      actions={
        <>
          <button
            type="button"
            className="em-slink"
            data-close=""
            disabled={busy}
            onClick={() => {
              if (removing) {
                setRemoving(false);
                setErr("");
              } else close();
            }}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            className={removing ? "em-sbtn em-remove" : "em-sbtn primary"}
            data-yes=""
            disabled={busy || changed}
            onClick={() => void (removing ? onClear() : onSave())}
          >
            {removing ? t("Remove") : t("Save", { $ctx: "Button: store the key on the server" })}
          </button>
        </>
      }
    >
      <div className="em-setup-fields">
        <Impact t={t} config={config} id={provider.id} />
        {removing ? (
          <p>{t("Services using this key may stop working. A server key will take over if available.")}</p>
        ) : (
          <>
            {provider.custom ? (
              <span className="em-sheet-meta">{provider.baseUrl}</span>
            ) : (
              <span className="em-sheet-meta">{powers(t, provider).join(SEP)}</span>
            )}
            {provider.id === "ins" && (
              <span className="em-sheet-meta">
                {t("Leave App ID and App Secret blank to keep the current credentials or use Facebook’s.")}
              </span>
            )}
            {provider.fields.map((f) => (
              <label key={f.name} data-part={f.name}>
                <span>
                  {fieldLabel(t, f)}
                  {f.set && <small>{` · ${source(t, f.from)}`}</small>}
                </span>
                <input
                  className="em-sheet-in"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.name === "key" ? (f.set ? t("Paste new key to replace") : t("Paste key")) : undefined}
                  value={values[f.name] ?? ""}
                  onChange={(e) => {
                    setErr("");
                    setValues({ ...values, [f.name]: e.target.value });
                  }}
                />
              </label>
            ))}
            <span className="em-sheet-meta">
              {t("Credentials are sent to {host} for residents of this city and are never returned to browsers", { host: props.host() })}
            </span>
            {cityKey && (
              <button
                type="button"
                className="em-slink danger"
                data-clear=""
                disabled={busy}
                onClick={() => {
                  setRemoving(true);
                  setErr("");
                }}
              >
                {t("Remove City Key")}
              </button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

function uniqueId(label: string, host: string, items: readonly CustomProviderDef[]): string {
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 26);
  const base = slug(label) || slug(host) || "api";
  let id = base;
  for (let i = 2; items.some((item) => item.id === id); i++) id = `${base}-${i}`;
  return id;
}

function endpoint(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (!/^https?:\/\//i.test(value) || value.length > 512 || !url.host || url.username || url.password || url.search || url.hash) return;
    return url;
  } catch {
    return;
  }
}

export function CustomProviderSheet({
  t,
  props,
  close,
  provider,
  onCreated,
}: ProviderEditor & { provider: EmbassyProvider | undefined; onCreated?: (id: string, model: string) => void }): ReactNode {
  const config = props.useEmbassy((s) => s.config);
  const list = config?.routes.customProviders ?? [];
  const current = list.find((p) => `custom:${p.id}` === provider?.id);
  const [original] = useState(current);
  const [label, setLabel] = useState(original?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(original?.baseUrl ?? "");
  const [models, setModels] = useState(original?.models.join(", ") ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [err, setErr] = useState("");
  const stale =
    !!provider &&
    (!original ||
      !current ||
      original.label !== current.label ||
      original.baseUrl !== current.baseUrl ||
      original.models.join("\n") !== current.models.join("\n"));
  async function save() {
    const name = label.trim();
    const url = endpoint(baseUrl.trim());
    const entries = [
      ...new Set(
        models
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    if (busy || stale || !config || !props.saveCustomProvider) return;
    if (!removing) {
      if (!name) return setErr(t("Enter a service name."));
      if (!url) return setErr(t("Enter an HTTP or HTTPS base URL without credentials, a query, or a fragment."));
      if (config.providers.some((p) => p.id !== provider?.id && p.label.toLowerCase() === name.toLowerCase()))
        return setErr(t("Choose a different name for this service."));
      if (!entries.length) return setErr(t("Enter at least one model name"));
      if (entries.length > 24 || entries.some((m) => m.length > 120))
        return setErr(t("Use up to 24 model IDs, each at most 120 characters."));
      if (key.trim() && (/^https?:/i.test(key.trim()) || /\s/.test(key.trim()) || key.trim().length > 500))
        return setErr(t("This doesn’t look like a {name} key.", { name }));
    }
    setBusy(true);
    setErr("");
    try {
      if (removing && original && props.removeCustomProvider) {
        await props.removeCustomProvider(original.id);
        props.toast(t("Service removed."));
      } else if (!removing && url) {
        const id = original?.id ?? uniqueId(name, url.hostname, list);
        await props.saveCustomProvider({
          id,
          label: name,
          baseUrl: original?.baseUrl ?? baseUrl.trim().replace(/\/+$/, ""),
          models: entries,
          ...(key.trim() ? { key: key.trim() } : {}),
        });
        if (onCreated && entries[0]) onCreated(id, entries[0]);
        else {
          props.actions.setProviderCategory("");
          props.actions.setProviderQuery("");
        }
        props.toast(t("Service saved."));
      }
      close();
    } catch {
      setBusy(false);
      setErr(t("Couldn’t update the service. Try again."));
    }
  }
  const error = stale ? t("Settings changed. Reopen to see the latest values.") : err;
  return (
    <Sheet
      open
      title={removing ? t("Delete {name}?", { name: original?.label ?? label }) : original ? t("Edit Service") : t("Add Custom API")}
      closeLabel={t("Close")}
      closable={!busy}
      onOpenChange={(on) => {
        if (!on && !busy) close();
      }}
      className="em-sheet em-setup-sheet"
      {...(error ? { error } : {})}
      actions={
        <>
          <button
            type="button"
            className="em-slink"
            data-close=""
            disabled={busy}
            onClick={() => {
              if (removing) {
                setRemoving(false);
                setErr("");
              } else close();
            }}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            className={removing ? "em-sbtn em-remove" : "em-sbtn primary"}
            data-yes=""
            disabled={busy || stale || !config}
            onClick={() => void save()}
          >
            {removing ? t("Delete") : t("Save")}
          </button>
        </>
      }
    >
      <div className="em-setup-fields">
        {provider && <Impact t={t} config={config} id={provider.id} />}
        {removing ? (
          <>
            <p>{t("This deletes the city key and removes this service from model settings and fallbacks.")}</p>
            {config?.routes.ai.main.provider === provider?.id && <p>{t("The default model will revert to DeepSeek · deepseek-flash.")}</p>}
          </>
        ) : (
          <>
            <label>
              {t("Service Name")}
              <input
                className="em-sheet-in"
                data-custom-label=""
                maxLength={64}
                autoComplete="off"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label>
              {t("OpenAI-Compatible Base URL")}
              <input
                className="em-sheet-in"
                data-custom-url=""
                type="url"
                readOnly={!!original}
                autoComplete="off"
                placeholder="https://api.example.com/v1"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </label>
            {original && <p className="em-sheet-meta">{t("Add a new service to use a different address.")}</p>}
            <label>
              {t("Model IDs")}
              <input
                className="em-sheet-in"
                data-custom-models=""
                spellCheck={false}
                value={models}
                placeholder={t("Separate model IDs with commas")}
                onChange={(e) => setModels(e.target.value)}
              />
            </label>
            {!original && (
              <label>
                {t("API Key")}
                <input
                  className="em-sheet-in"
                  data-custom-key=""
                  autoComplete="off"
                  spellCheck={false}
                  type="password"
                  value={key}
                  placeholder={t("Add now or before use")}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            )}
            {original && props.removeCustomProvider && (
              <button
                type="button"
                className="em-slink danger"
                data-remove-custom={provider?.id}
                disabled={busy}
                onClick={() => {
                  setRemoving(true);
                  setErr("");
                }}
              >
                {t("Delete Service")}
              </button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
