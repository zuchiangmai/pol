import {
  AI_ACCESS_STANDINGS,
  AI_CAPABILITY_PROFILES,
  type AiAccessStanding,
  type AiCapabilityPolicy,
  type AiCapabilityProfileId,
  type AiQueryablePlugin,
  type AiSubCapability,
  isAiCapabilityProfileId,
  type ModelTarget,
} from "@pol/svc-kit/catalog";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useState } from "react";
import type { EmbassyConfigState, EmbassyProvider, EmbassyRoutesUpdate } from "../model.ts";
import {
  chainFor,
  formatTarget,
  GROUPS,
  type ModelSelection,
  type ModelSlot,
  modelLabel,
  modelPatch,
  modelSuggestionsFor,
  policyChanges,
  policyFor,
  providerReady,
  sameModel,
  sameTargets,
  slotName,
  supportsSlot,
  targetOf,
} from "./model-settings.ts";
import { Ico, keyMark } from "./parts.tsx";
import { CustomProviderSheet, ProviderKeySheet } from "./providers.tsx";
import type { Desk, EmbassyProps, T } from "./types.ts";

function modelStatus(t: T, provider: EmbassyProvider | undefined): string {
  if (!provider || provider.status === "missing") return t("Key Required");
  return provider.status === "ok" ? "" : keyMark(t, provider.status);
}

function summary(t: T, config: EmbassyConfigState, slot: ModelSelection) {
  if (slot === "fallbacks") {
    const list = config.routes.ai.fallbacks;
    const issues = list.filter((target) => !config.providers.some((p) => p.id === target.provider && providerReady(p)));
    return {
      detail: list.map((item) => formatTarget(config.providers, item)).join(" → ") || t("No fallback models"),
      mode: list.length ? String(list.length) : t("Add"),
      issue: issues.length ? t("Needs Attention") : "",
    };
  }
  const saved = targetOf(config.routes, slot);
  const active = chainFor(config, slot)[0];
  const target = saved ?? active;
  const provider = config.providers.find((p) => p.id === target?.provider);
  return {
    detail: target ? formatTarget(config.providers, target) : t("No model available"),
    mode: saved ? t("Selected") : t("Automatic"),
    issue: target ? modelStatus(t, provider) : "",
    current:
      saved && active && !sameModel(saved, active) ? t("In use now · {model}", { model: formatTarget(config.providers, active) }) : "",
  };
}

export function ModelsPage({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, props, open, closed } = desk;
  const config = props.useEmbassy((s) => s.config);
  if (!config)
    return (
      <p className="em-quiet" role="status">
        {t("Model settings are unavailable.")}
      </p>
    );
  const needsSetup = !config.resolved.aiMain.length && !closed;
  const names = [t("City Defaults"), t("By Task"), t("Translation, Images & Audio")];
  return (
    <div className="em-models" data-routes-summary="">
      {needsSetup && (
        <div className="em-setup-line em-setup-start">
          <span>{t("No default model is available.")}</span>
          <a href={`${desk.base}/providers`} className="em-b primary">
            {t("Set Up API Service")}
          </a>
        </div>
      )}
      {GROUPS.map((group, index) => (
        <section key={group[0]}>
          <h2 className="em-setup-label">{names[index]}</h2>
          <div className="em-setup-list">
            {group.map((slot) => {
              const info = summary(t, config, slot);
              const edit = !closed && !!props.setRoutes;
              return (
                <button
                  type="button"
                  key={slot}
                  className="em-model-row"
                  data-model-slot={slot}
                  disabled={!edit}
                  onClick={() => open({ kind: "routes", slot })}
                >
                  <b>{slotName(t, slot)}</b>
                  <span className="em-model-detail">
                    {info.detail}
                    {info.current && <small>{info.current}</small>}
                  </span>
                  <span className={info.issue ? "em-setup-alert" : "em-model-mode"}>{info.issue || info.mode}</span>
                  {edit && <Ico name="right" size={16} />}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function subCapabilityLabel(t: T, cap: AiSubCapability): string {
  switch (cap) {
    case "records":
      return t("Records");
    case "blobs":
      return t("Files");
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
    case "garden":
      return t("Garden");
    case "podcast":
      return t("Podcast");
    case "poap":
      return t("POAP");
    case "curate":
      return t("Curate");
    case "plaza":
      return t("Plaza");
    case "card":
      return t("Card");
    case "echo":
      return t("Echo");
    case "sola":
      return t("Social Layer");
    case "zutalk":
      return t("ZuTalk");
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

function toggle<T>(values: readonly T[], item: T, allowed: readonly T[]): readonly T[] {
  return allowed.filter((v) => (v === item ? !values.includes(v) : values.includes(v)));
}

type Policy = Required<AiCapabilityPolicy>;
function Access({ t, id, value, change }: { t: T; id: AiCapabilityProfileId; value: Policy; change: (next: Policy) => void }) {
  const limits = AI_CAPABILITY_PROFILES[id].defaultUses;
  return (
    <section className="em-access" aria-label={t("Access & Tools")}>
      <fieldset data-route={`${id}-who`}>
        <legend>{t("Who Can Use It")}</legend>
        <div className="em-access-options em-access-roles">
          {AI_ACCESS_STANDINGS.map((who) => (
            <label key={who}>
              <input type="radio" name={`${id}-who`} value={who} checked={value.who === who} onChange={() => change({ ...value, who })} />
              {standingLabel(t, who)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>{t("Tools")}</legend>
        <div className="em-access-options">
          {limits.maxCapabilities.map((cap) => (
            <label key={cap}>
              <input
                type="checkbox"
                data-profile-cap={`${id}:${cap}`}
                checked={value.capabilities.includes(cap)}
                onChange={() => change({ ...value, capabilities: toggle(value.capabilities, cap, limits.maxCapabilities) })}
              />
              {subCapabilityLabel(t, cap)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>{t("Data Sources")}</legend>
        <div className="em-access-options">
          {limits.maxPlugins.map((plugin) => (
            <label key={plugin}>
              <input
                type="checkbox"
                data-profile-plugin={`${id}:${plugin}`}
                checked={value.plugins.includes(plugin)}
                onChange={() => change({ ...value, plugins: toggle(value.plugins, plugin, limits.maxPlugins) })}
              />
              {pluginDomainLabel(t, plugin)}
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}

interface EditorProps {
  t: T;
  props: EmbassyProps;
  config: EmbassyConfigState;
  close: () => void;
}

function initialTarget(config: EmbassyConfigState, slot: ModelSlot, provider: string): ModelTarget {
  return {
    provider,
    model: modelSuggestionsFor(provider, slot, config.routes)[0] ?? "",
    ...(provider === "openrouter" && slot !== "art" && slot !== "stt" ? { zdr: true } : {}),
  };
}

type ServiceSetup = EmbassyProvider | "new";

function ServiceEditor({
  t,
  props,
  setup,
  close,
  change,
}: Pick<EditorProps, "t" | "props" | "close"> & { setup: ServiceSetup; change: (target: ModelTarget) => void }) {
  return setup === "new" ? (
    <CustomProviderSheet
      t={t}
      props={props}
      provider={undefined}
      close={close}
      onCreated={(id, model) => change({ provider: `custom:${id}`, model })}
    />
  ) : (
    <ProviderKeySheet t={t} props={props} provider={setup} close={close} />
  );
}

function TargetFields({
  canAdd,
  t,
  config,
  slot,
  target,
  original,
  change,
  setup,
}: {
  t: T;
  config: EmbassyConfigState;
  slot: ModelSlot;
  target: ModelTarget;
  original: ModelTarget | undefined;
  change: (next: ModelTarget) => void;
  setup: (provider: ServiceSetup) => void;
  canAdd: boolean;
}) {
  const providers = config.providers
    .filter((p) => supportsSlot(p, slot))
    .sort((a, b) => Number(providerReady(b)) - Number(providerReady(a)));
  const selected = providers.find((p) => p.id === target.provider);
  const choicesFor = (provider: string) => {
    const selected = original ?? chainFor(config, slot)[0];
    const options = modelSuggestionsFor(provider, slot, config.routes);
    return selected?.provider === provider && !options.includes(selected.model) ? [selected.model, ...options] : options;
  };
  const choices = choicesFor(target.provider);
  const suggestions = modelSuggestionsFor(target.provider, slot, config.routes);
  const [manual, setManual] = useState(!choices.includes(target.model));
  const status = selected ? modelStatus(t, selected) : "";
  return (
    <>
      <label>
        {t("API Service")}
        <select
          className="em-sheet-in"
          value={target.provider}
          data-route={`${slot}-provider`}
          onChange={(event) => {
            if (!event.target.value && canAdd) {
              setup("new");
              return;
            }
            const provider = event.target.value;
            const next = provider === original?.provider ? original : initialTarget(config, slot, provider);
            setManual(!choicesFor(provider).includes(next.model));
            change(next);
          }}
        >
          {!selected && (
            <option value={target.provider} disabled>
              {target.provider || t("Choose a service")}
            </option>
          )}
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
              {!providerReady(p) ? ` · ${modelStatus(t, p)}` : ""}
            </option>
          ))}
          {canAdd && slot !== "art" && slot !== "stt" && <option value="">{`${t("Add Custom API")}…`}</option>}
        </select>
      </label>
      {selected && status && (
        <div className="em-setup-line" role="status">
          <span className="em-setup-alert">{status}</span>
          <button type="button" className="em-slink" data-setup-key="" onClick={() => setup(selected)}>
            {selected.status === "missing" ? t("Add API Key") : t("Manage Key")}
          </button>
        </div>
      )}
      {choices.length > 0 && (
        <label>
          {t("Model")}
          <select
            className="em-sheet-in"
            data-route={`${slot}-model`}
            value={manual ? "" : target.model}
            onChange={(e) => {
              setManual(!e.target.value);
              change({ ...target, model: e.target.value });
            }}
          >
            {choices.map((option) => (
              <option key={option} value={option} title={option}>
                {suggestions.includes(option) ? modelLabel({ provider: target.provider, model: option }) : `${t("Selected")} · ${option}`}
              </option>
            ))}
            <option value="">{t("Other Model…")}</option>
          </select>
        </label>
      )}
      {(manual || !choices.length) && (
        <label>
          {t("Model ID")}
          <input
            className="em-sheet-in"
            spellCheck={false}
            autoComplete="off"
            value={target.model}
            maxLength={160}
            data-model-id=""
            onChange={(e) => change({ ...target, model: e.target.value })}
          />
        </label>
      )}
    </>
  );
}

function validTarget(config: EmbassyConfigState, slot: ModelSlot, target: ModelTarget): boolean {
  return !!target.model.trim() && config.providers.some((p) => p.id === target.provider && supportsSlot(p, slot) && providerReady(p));
}

function SaveSheet({
  t,
  props,
  close,
  title,
  update,
  blocked,
  stale,
  children,
}: Omit<EditorProps, "config"> & {
  title: string;
  update: EmbassyRoutesUpdate;
  blocked: boolean;
  stale: boolean;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const disabled = blocked || stale || !props.setRoutes || !Object.keys(update).length || busy;
  async function save() {
    if (disabled || !props.setRoutes) return;
    setBusy(true);
    try {
      await props.setRoutes(update);
      props.toast(t("Model settings saved."));
      close();
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }
  const error = stale
    ? t("Settings changed. Reopen to see the latest values.")
    : failed
      ? t("Couldn’t save model settings. Try again.")
      : "";
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on && !busy) close();
      }}
      title={title}
      closeLabel={t("Close")}
      className="em-sheet em-setup-sheet"
      closable={!busy}
      {...(error ? { error } : {})}
      actions={
        <>
          <button type="button" className="em-slink" disabled={busy} onClick={close}>
            {t("Cancel")}
          </button>
          <button type="button" className="em-sbtn primary" disabled={disabled} onClick={() => void save()} data-yes="">
            {t("Save")}
          </button>
        </>
      }
    >
      <div className="em-setup-fields">{children}</div>
    </Sheet>
  );
}

function ModelEditor({ slot, ...editor }: EditorProps & { slot: ModelSlot }) {
  const { t, config, props } = editor;
  const [start] = useState(config.routes);
  const original = targetOf(start, slot);
  const current = chainFor(config, slot);
  const optional = slot !== "main" && slot !== "art" && slot !== "stt";
  const [auto, setAuto] = useState(optional && !original);
  const [target, setTarget] = useState(() => original ?? current[0] ?? initialTarget(config, slot, start.ai.main.provider));
  const [provider, setup] = useState<ServiceSetup>();
  const [policy, setPolicy] = useState(() => (isAiCapabilityProfileId(slot) ? policyFor(start, slot) : undefined));
  if (provider) return <ServiceEditor t={t} props={props} setup={provider} close={() => setup(undefined)} change={setTarget} />;
  const next = auto ? undefined : { ...target, model: target.model.trim() };
  const patch = modelPatch(slot, original, next);
  const hasTarget = Object.keys(patch).length > 0;
  const changed = isAiCapabilityProfileId(slot) && policy ? policyChanges(policyFor(start, slot), policy) : {};
  const hasPolicy = Object.keys(changed).length > 0;
  const update = hasPolicy ? { ...patch, profiles: { [slot]: changed } } : patch;
  const latest = targetOf(config.routes, slot);
  const stale =
    (hasTarget && (!sameModel(original, latest) || original?.zdr !== latest?.zdr)) ||
    (hasPolicy &&
      isAiCapabilityProfileId(slot) &&
      !!Object.keys(policyChanges(policyFor(start, slot), policyFor(config.routes, slot))).length);
  const blocked = hasTarget && !!next && !validTarget(config, slot, next);
  const order = !hasTarget && (
    <div className="em-setup-current">
      <b>{t("Current Order")}</b>
      {current.length ? (
        <ol>
          {current.map((item) => (
            <li key={JSON.stringify([item.provider, item.model])}>{formatTarget(config.providers, item)}</li>
          ))}
        </ol>
      ) : (
        <p className="em-sheet-meta">{t("No model available")}</p>
      )}
    </div>
  );
  return (
    <SaveSheet {...editor} title={slotName(t, slot)} update={update} blocked={blocked} stale={stale}>
      {optional && (
        <div className="em-model-choice">
          <fieldset className="em-setup-tabs" aria-label={t("Model Selection")}>
            <button type="button" aria-pressed={auto} onClick={() => setAuto(true)} data-route={`${slot}-auto`}>
              {t("Automatic")}
            </button>
            <button type="button" aria-pressed={!auto} onClick={() => setAuto(false)} data-route={`${slot}-pin`}>
              {t("Choose Model")}
            </button>
          </fieldset>
          {policy && (
            <label className="em-thinking" htmlFor={`em-${slot}-think`}>
              {t("Extended Thinking")}
              <Switch
                id={`em-${slot}-think`}
                checked={policy.think}
                data-route={`${slot}-think`}
                onCheckedChange={(think) => setPolicy({ ...policy, think })}
              />
            </label>
          )}
        </div>
      )}
      {!auto && (
        <TargetFields
          canAdd={!!props.saveCustomProvider}
          t={t}
          config={config}
          slot={slot}
          target={target}
          original={original}
          change={setTarget}
          setup={setup}
        />
      )}
      {auto && !original && !current.length && (
        <button
          type="button"
          className="em-slink"
          onClick={() => {
            editor.close();
            props.go("/embassy/providers");
          }}
        >
          {t("Set Up API Service")}
        </button>
      )}
      {auto && original ? <p className="em-sheet-meta">{t("Saving removes this selection and restores automatic routing.")}</p> : null}
      {auto && order}
      {policy && isAiCapabilityProfileId(slot) && <Access t={t} id={slot} value={policy} change={setPolicy} />}
      {!auto && order}
    </SaveSheet>
  );
}

function FallbackEditor(editor: EditorProps) {
  const { config, t, props } = editor;
  const [initial] = useState(config.routes.ai.fallbacks);
  const [items, setItems] = useState(initial);
  const [editing, edit] = useState<{ index: number; draft: ModelTarget }>();
  function setDraft(draft: ModelTarget) {
    if (editing) edit({ ...editing, draft });
  }
  const [provider, setup] = useState<ServiceSetup>();
  if (provider) return <ServiceEditor t={t} props={props} setup={provider} close={() => setup(undefined)} change={setDraft} />;
  const stale = !sameTargets(initial, config.routes.ai.fallbacks);
  const update = sameTargets(initial, items) ? {} : { aiFallbacks: items };
  function move(i: number, direction: number) {
    const list = [...items];
    const [item] = list.splice(i, 1);
    if (item) list.splice(i + direction, 0, item);
    setItems(list);
  }
  function start(i: number) {
    const provider = config.providers.find((p) => supportsSlot(p, "main") && providerReady(p) && p.id !== config.routes.ai.main.provider);
    edit({ index: i, draft: items[i] ?? initialTarget(config, "main", provider?.id ?? config.routes.ai.main.provider) });
  }
  if (editing) {
    const { index, draft } = editing;
    const next = { ...draft, model: draft.model.trim() };
    const duplicate = sameModel(next, config.routes.ai.main) || items.some((item, i) => i !== index && sameModel(item, next));
    return (
      <Sheet
        open
        title={t("Fallback Model")}
        closeLabel={t("Close")}
        className="em-sheet em-setup-sheet"
        onOpenChange={(on) => {
          if (!on) edit(undefined);
        }}
        actions={
          <>
            <button type="button" className="em-slink" onClick={() => edit(undefined)}>
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="em-sbtn primary"
              data-done=""
              disabled={duplicate || !validTarget(config, "main", next)}
              onClick={() => {
                const list = [...items];
                list[index] = next;
                setItems(list);
                edit(undefined);
              }}
            >
              {t("Done")}
            </button>
          </>
        }
      >
        <div className="em-setup-fields">
          <TargetFields
            canAdd={!!props.saveCustomProvider}
            t={t}
            config={config}
            slot="main"
            target={draft}
            original={items[index]}
            change={setDraft}
            setup={setup}
          />
          {duplicate && (
            <span role="status" className="em-setup-alert">
              {t("This model is already in the list.")}
            </span>
          )}
        </div>
      </Sheet>
    );
  }
  return (
    <SaveSheet {...editor} title={t("Fallback Models")} update={update} blocked={false} stale={stale}>
      <p className="em-sheet-meta">
        {t("Default Model")} · {formatTarget(config.providers, config.routes.ai.main)}
      </p>
      {items.map((item, i) => {
        const name = formatTarget(config.providers, item);
        const status = modelStatus(
          t,
          config.providers.find((p) => p.id === item.provider),
        );
        return (
          <div key={JSON.stringify([item.provider, item.model])} className="em-fallback" data-fallback={i}>
            <button type="button" className="em-fallback-name" onClick={() => start(i)}>
              {i + 1}. {name}
              {status && <small className="em-setup-alert">{status}</small>}
            </button>
            <div className="em-setup-line">
              <button
                type="button"
                className="em-slink"
                data-move="up"
                aria-label={t("Move {model} up", { model: name })}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                {t("Move Up")}
              </button>
              <button
                type="button"
                className="em-slink"
                data-move="down"
                aria-label={t("Move {model} down", { model: name })}
                disabled={i === items.length - 1}
                onClick={() => move(i, 1)}
              >
                {t("Move Down")}
              </button>
              <button
                type="button"
                className="em-slink danger"
                data-drop=""
                aria-label={t("Remove {model}", { model: name })}
                onClick={() => setItems(items.filter((_, j) => j !== i))}
              >
                {t("Remove")}
              </button>
            </div>
          </div>
        );
      })}
      {items.length < 16 && (
        <button type="button" className="em-slink" data-add-fallback="" onClick={() => start(items.length)}>
          {t("Add Fallback Model")}
        </button>
      )}
    </SaveSheet>
  );
}

export function RouteSheet({ slot, ...editor }: EditorProps & { slot: ModelSelection }) {
  return slot === "fallbacks" ? <FallbackEditor {...editor} /> : <ModelEditor slot={slot} {...editor} />;
}
