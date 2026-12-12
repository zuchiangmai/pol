import { CAPABILITY_BY_ID, SERVICE_CATEGORIES } from "@pol/svc-kit/catalog";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ChangeEvent, type FormEvent, type ReactNode, useId, useMemo, useRef, useState } from "react";
import type {
  PersonalAiConfig,
  PersonalAiInput,
  ServiceRow,
  ServiceSource,
  SocialAccountState,
  SocialPlatform,
  SourceCard,
  SourceKey,
  SourceKind,
} from "../model.ts";
import { AiUsagePanel } from "./ai-usage.tsx";
import { type HallSectionOwner, type ServicesFace, ServicesNav, type ServicesProps } from "./nav.tsx";
import "./services.css";

export type { HallSectionOwner, ServicesFace, ServicesProps };

type T = ServicesProps["t"];
type Actions = Pick<ServicesProps, "choose" | "setKey" | "deleteKey" | "importEnv" | "configurePersonalAi" | "clearPersonalAi">;

const AUTO = "__pol_auto__";
const CONTROL_PLANE_SERVICES = new Set(["switch", "config", "quota"]);

const ORDER: Readonly<Record<string, number>> = {
  ai: 1,
  stt: 2,
  zutalk: 3,
  art: 4,
  echo: 5,
  link: 6,
  shot: 7,
  geo: 8,
  feed: 9,
  sola: 10,
  x: 11,
  ins: 12,
  fb: 13,
  threads: 14,
  bsky: 15,
  farcaster: 16,
  live: 17,
};

const EXTRA_CATEGORY: Readonly<Record<string, string>> = {
  feed: "web",
  x: "channels",
  ins: "channels",
  fb: "channels",
  threads: "channels",
  bsky: "channels",
  farcaster: "channels",
};

const categoryIdOf = (name: string): string => CAPABILITY_BY_ID.get(name)?.category ?? EXTRA_CATEGORY[name] ?? "infra";
const categoryTitleOf = (catId: string, t: T): string => {
  const title = SERVICE_CATEGORIES.find((c) => c.id === catId)?.title;
  return title ? t(title) : t("Other");
};

const named = (name: string, t: T): string =>
  ({
    ai: "AI",
    stt: t("Speech to text"),
    zutalk: t("ZuTalk Live Captions & Quota"),
    art: t("Badge illustration"),
    echo: t("Echo Multi-Channel Discovery"),
    link: t("Link previews"),
    shot: t("Web screenshots"),
    geo: t("Places"),
    sola: "Social Layer",
    bsky: "Bluesky",
    farcaster: "Farcaster",
    x: "X",
    ins: "Instagram",
    fb: "Facebook",
    threads: "Threads",
    live: t("Live Anonymous Pass"),
  })[name] ??
  CAPABILITY_BY_ID.get(name)?.title ??
  name;

const describe = (name: string, t: T): string =>
  ({
    ai: t("Summarizes views, translates and organizes content"),
    stt: t("Turns event recordings into text"),
    zutalk: t("Issues live caption tokens and runs community transcription and translation"),
    art: t("Draws event badges and runs related searches"),
    echo: t("Searches event mentions across public communities, web search, and social platforms"),
    link: t("Fetches titles, summaries and preview images from other websites"),
    shot: t("Takes preview screenshots of personal websites and links"),
    geo: t("Finds event places and their coordinates"),
    feed: t("Fetches podcast feeds"),
    sola: t("Syncs events from Social Layer"),
    bsky: t("Connect Bluesky to post, schedule and reply"),
    farcaster: t("Connect Farcaster to cast, choose channels and reply"),
    x: t("Connect X to post threads, schedule and reply"),
    ins: t("Connect an Instagram professional account to post carousels and manage comments"),
    fb: t("Connect a Facebook Page to post updates, schedule and manage comments"),
    threads: t("Connect Threads to post threads, schedule and reply"),
    live: t("Issues blind-signed live session passes and relays anonymous opinions"),
  })[name] ??
  CAPABILITY_BY_ID.get(name)?.summary ??
  "";

const kindLabel = (kind: SourceKind, t: T): string =>
  kind === "city" ? t("From the city") : kind === "local" ? t("This device") : t("App");

const sourceName = (s: ServiceSource, city: string): string => (s.kind === "city" && city ? city : s.label);

const isNonCity = (row: ServiceRow): boolean => {
  const active = row.sources.find((s) => s.id === row.active);
  return active !== undefined && active.kind !== "city";
};

const rankOf = (row: ServiceRow): number => {
  if (row.active === undefined) return 0;
  if (isNonCity(row)) return 1;
  return 2;
};

const sortedRows = (rows: readonly ServiceRow[]): readonly ServiceRow[] =>
  [...rows].sort((a, b) => {
    const r = rankOf(a) - rankOf(b);
    if (r !== 0) return r;
    const o = (ORDER[a.name] ?? 99) - (ORDER[b.name] ?? 99);
    return o !== 0 ? o : a.name.localeCompare(b.name);
  });

export function ServicesSection(props: ServicesProps): ReactNode {
  const {
    useServices,
    useCity,
    toast,
    choose,
    setKey,
    deleteKey,
    importEnv,
    configurePersonalAi,
    clearPersonalAi,
    t,
    section,
    place,
    home = "/settings/hall",
  } = props;
  const rawList = useServices((s) => s.rows);
  const me = props.useMe((m) => m.did);
  const cityId = useCity((c) => c.did);
  const eligible = useCity((c) => c.resident || c.roles.includes("coordinator"));
  const quota = rawList.find((row) => row.name === "quota");
  const active = quota?.sources.some((source) => source.id === quota.active && source.kind === "city");
  const list = useMemo(() => rawList.filter((r) => !CONTROL_PLANE_SERVICES.has(r.name)), [rawList]);
  if (place === "nav") return <ServicesNav {...props} />;
  if (place !== "pane" || section !== "services") return null;
  const postPath = home.endsWith("/settings/hall") ? `${home.slice(0, -"/settings/hall".length)}/post` : "/post";
  return (
    <Pane
      usage={
        me && cityId && eligible && active && props.aiUsage ? <AiUsagePanel key={`${cityId}:${me}`} read={props.aiUsage} t={t} /> : null
      }
      list={list}
      postPath={postPath}
      useServices={useServices}
      useCity={useCity}
      toast={toast}
      choose={choose}
      setKey={setKey}
      deleteKey={deleteKey}
      importEnv={importEnv}
      {...(configurePersonalAi ? { configurePersonalAi } : {})}
      {...(clearPersonalAi ? { clearPersonalAi } : {})}
      t={t}
    />
  );
}

function Pane({
  usage,
  list,
  postPath,
  useServices,
  useCity,
  toast,
  choose,
  setKey,
  deleteKey,
  importEnv,
  configurePersonalAi,
  clearPersonalAi,
  t,
}: Actions &
  Pick<ServicesProps, "useServices" | "useCity" | "toast" | "t"> & {
    readonly usage: ReactNode;
    readonly list: readonly ServiceRow[];
    readonly postPath: string;
  }): ReactNode {
  const city = useCity((c) => (c.did ? c.name : ""));
  const resident = useCity((c) => !c.did || c.resident);
  const cards = useServices((s) => s.cards);
  const loose = useServices((s) => s.loose);
  const social = useServices((s) => s.social);
  const personalAi = useServices((s) => s.personalAi);
  const usingPersonal = list.some((row) => row.name === "ai" && row.chosen === "personal-ai");
  const [importOpen, setImportOpen] = useState(false);
  const [personalAiOpen, setPersonalAiOpen] = useState(false);
  const [catFilter, setCatFilter] = useState("");
  const [editing, setEditing] = useState<SourceKey | undefined>(undefined);

  const ordered = sortedRows(list);
  const categoriesPresent = useMemo(() => {
    const seen = new Set(ordered.map((r) => categoryIdOf(r.name)));
    return SERVICE_CATEGORIES.filter((c) => seen.has(c.id));
  }, [ordered]);
  const visibleRows = catFilter ? ordered.filter((r) => categoryIdOf(r.name) === catFilter) : ordered;
  const managedCards = cards.filter((c) => c.source.kind !== "city" || c.keys.length > 0);
  const totalKeys = managedCards.reduce((n, c) => n + c.keys.length, 0) + loose.length;

  return (
    <div className="sv">
      {usage}
      {ordered.length ? (
        <>
          <Summary rows={ordered} city={city} resident={resident} t={t} />
          <h3 className="hl-sub">{t("App services")}</h3>
          {ordered.length >= 4 && categoriesPresent.length >= 2 ? (
            <div className="sv-cats" role="tablist" aria-label={t("Filter by capability domain")}>
              <button type="button" className={`sv-cat-chip${catFilter === "" ? " on" : ""}`} onClick={() => setCatFilter("")}>
                {t("All")}
              </button>
              {categoriesPresent.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`sv-cat-chip${catFilter === c.id ? " on" : ""}`}
                  onClick={() => setCatFilter(c.id)}
                >
                  {t(c.title)}
                </button>
              ))}
            </div>
          ) : null}
          <ul className="plain set hl-rows sv-list">
            {visibleRows.map((row) => (
              <Service key={row.name} row={row} choose={choose} city={city} t={t} />
            ))}
          </ul>
        </>
      ) : (
        <p className="hl-foot sv-empty">{t("No services yet")}</p>
      )}

      {social && social.length > 0 ? (
        <>
          <h3 className="hl-sub">{t("Social accounts")}</h3>
          <ul className="plain set hl-rows sv-social-list">
            {social.map((item) => (
              <SocialRow key={item.platform} item={item} href={`${postPath}?connect=${item.platform}`} t={t} />
            ))}
          </ul>
        </>
      ) : null}

      <h3 className="hl-sub">{t("Environment variables and keys")}</h3>
      <ul className="plain set hl-rows sv-env-entry">
        <li className="sv-action-li">
          <button type="button" className="sv-action" onClick={() => setImportOpen(true)}>
            <span className="sv-row-main">
              <b>{t("Import Environment Variables")}</b>
              <span className="sv-desc">{t("Paste .env contents or choose a file to save keys on this device.")}</span>
            </span>
            {totalKeys > 0 ? <span className="meta sv-count">{t("{n}", { n: totalKeys })}</span> : null}
            <i className="hl-go" aria-hidden="true">
              ›
            </i>
          </button>
        </li>
        {configurePersonalAi ? (
          <li className="sv-action-li">
            <button type="button" className="sv-action" data-personal-ai="" onClick={() => setPersonalAiOpen(true)}>
              <span className="sv-row-main">
                <b>{t("Personal or Local AI Source (BYOK / Ollama)")}</b>
                <span className="sv-desc">
                  {personalAi
                    ? t("Configured {label} · {model} (stored locally, works offline)", {
                        label: personalAi.label,
                        model: personalAi.model,
                      })
                    : t(
                        "Bring your own OpenRouter / OpenAI / DeepSeek key or connect local Ollama. It is used only after you turn it on here.",
                      )}
                </span>
              </span>
              <span className={`sv-key-val${personalAi ? "" : " unset"}`}>{personalAi ? t("Configured") : t("Not configured")}</span>
              <i className="hl-go" aria-hidden="true">
                ›
              </i>
            </button>
          </li>
        ) : null}
      </ul>

      {managedCards.length || loose.length ? (
        <div className="sv-stack">
          {managedCards.map((card) => (
            <Card key={card.source.id} card={card} city={city} onEdit={setEditing} t={t} />
          ))}
          {loose.length ? <Loose keys={loose} onEdit={setEditing} t={t} /> : null}
        </div>
      ) : null}

      <p className="hl-foot">{t("Keys and variables imported here stay on this device and are never synced to a server.")}</p>

      <ImportSheet open={importOpen} onOpenChange={setImportOpen} importEnv={importEnv} toast={toast} t={t} />
      {configurePersonalAi && personalAiOpen ? (
        <PersonalAiSheet
          key={JSON.stringify([personalAi, usingPersonal])}
          onOpenChange={setPersonalAiOpen}
          current={personalAi}
          usingPersonal={usingPersonal}
          configurePersonalAi={configurePersonalAi}
          {...(clearPersonalAi ? { clearPersonalAi } : {})}
          toast={toast}
          t={t}
        />
      ) : null}
      <KeySheet
        key={editing?.name ?? ""}
        target={editing}
        onClose={() => setEditing(undefined)}
        setKey={setKey}
        deleteKey={deleteKey}
        toast={toast}
        t={t}
      />
    </div>
  );
}

function Summary({
  rows,
  city,
  resident,
  t,
}: {
  readonly rows: readonly ServiceRow[];
  readonly city: string;
  readonly resident: boolean;
  readonly t: T;
}): ReactNode {
  const missing = rows.filter((r) => r.active === undefined).length;
  const available = rows.length - missing;
  const custom = rows.filter(isNonCity).length;
  const headline =
    missing === 0
      ? t("All {n} services are working", { n: rows.length })
      : available > 0
        ? t("{available} available, {missing} unavailable", { available, missing })
        : t("{n} unavailable", { n: missing });
  const detail = !city
    ? t("When you don’t choose a source, services from the current city are used first.")
    : !resident
      ? t("Showing public services only. Become a resident of {city} to use AI, speech to text and more.", { city })
      : custom > 0
        ? t("Using services from {city} by default. {n} use another source.", { city, n: custom })
        : missing > 0
          ? t("Services come from {city}. Services without a source are unavailable.", { city })
          : t("All provided by {city} and ready for apps to use.", { city });
  return (
    <section className="sv-summary" aria-label={t("Service Overview")}>
      <div className="sv-summary-head">
        <span className={`sv-dot ${missing > 0 ? "bad" : "ok"}`} aria-hidden="true" />
        <b>{headline}</b>
      </div>
      <p className="sv-summary-sub">{detail}</p>
    </section>
  );
}

function Service({ row, choose, city, t }: Pick<Actions, "choose"> & { readonly row: ServiceRow; readonly city: string; readonly t: T }) {
  const active = row.sources.find((s) => s.id === row.active);
  const defaultSource = row.sources.find((s) => s.kind === "city") ?? (row.sources.length === 1 ? row.sources[0] : undefined);
  const switchable = row.sources.length > 1 || (row.chosen !== undefined && !active && row.sources.length > 0);
  const custom = active !== undefined && active.kind !== "city";
  const info = describe(row.name, t);
  const title = named(row.name, t);

  let control: ReactNode;
  if (switchable) {
    const triggerLabel = active ? sourceName(active, city) : row.chosen !== undefined ? t("Source unavailable") : t("Default");
    control = (
      <Select value={row.chosen ?? AUTO} onValueChange={(v) => void choose(row.name, v === AUTO ? undefined : v)}>
        <SelectTrigger
          className={`sv-pick${custom ? " custom" : !active ? " bad" : ""}`}
          aria-label={t("Source for {service}", { service: title })}
        >
          <SelectValue>{triggerLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem
            value={AUTO}
            hint={defaultSource ? t("Currently using {source}", { source: sourceName(defaultSource, city) }) : undefined}
          >
            {t("Default")}
          </SelectItem>
          <SelectSeparator />
          {row.sources.map((s) => (
            <SelectItem key={s.id} value={s.id} hint={kindLabel(s.kind, t)}>
              {sourceName(s, city)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (active) {
    control = <span className={`sv-source${custom ? " custom" : ""}`}>{sourceName(active, city)}</span>;
  } else {
    control = <span className="sv-status bad">{t("Unavailable")}</span>;
  }

  return (
    <li className="sv-row" data-cat={categoryIdOf(row.name)}>
      <span className="sv-row-main">
        <span className="sv-row-head">
          <b>{title}</b>
          <span className="sv-cat-pill">{categoryTitleOf(categoryIdOf(row.name), t)}</span>
        </span>
        {!active ? (
          <span className="sv-bad">
            {row.sources.length > 0 && row.chosen !== undefined
              ? t("The chosen source is unavailable. Choose another source.")
              : t("No source. Apps that need it won’t work.")}
          </span>
        ) : info ? (
          <span className="sv-desc">{info}</span>
        ) : null}
      </span>
      {control}
    </li>
  );
}

function Card({
  card,
  city,
  onEdit,
  t,
}: {
  readonly card: SourceCard;
  readonly city: string;
  readonly onEdit: (key: SourceKey) => void;
  readonly t: T;
}) {
  return (
    <section className="sv-card">
      <header className="sv-card-head">
        <div className="sv-card-title">
          <b>{sourceName(card.source, city)}</b>
          <span className="sv-badge">{kindLabel(card.source.kind, t)}</span>
        </div>
        {card.services.length ? (
          <ul className="sv-tags" aria-label={t("Provided services")}>
            {card.services.map((s) => (
              <li key={s} className="sv-tag">
                {named(s, t)}
              </li>
            ))}
          </ul>
        ) : null}
      </header>
      {card.keys.length ? (
        <div className="sv-keys">
          {card.keys.map((k) => (
            <KeyRow key={k.name} k={k} onEdit={onEdit} t={t} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Loose({ keys, onEdit, t }: { readonly keys: readonly SourceKey[]; readonly onEdit: (key: SourceKey) => void; readonly t: T }) {
  return (
    <section className="sv-card">
      <header className="sv-card-head">
        <div className="sv-card-title">
          <b>{t("Unused keys")}</b>
        </div>
        <p className="sv-card-note">{t("No source uses them yet.")}</p>
      </header>
      <div className="sv-keys">
        {keys.map((k) => (
          <KeyRow key={k.name} k={k} onEdit={onEdit} t={t} />
        ))}
      </div>
    </section>
  );
}

function KeyRow({ k, onEdit, t }: { readonly k: SourceKey; readonly onEdit: (key: SourceKey) => void; readonly t: T }) {
  const where = k.hosts.length ? t("Sent only to {hosts}", { hosts: k.hosts.join("、") }) : t("Not sent anywhere");
  return (
    <button type="button" className="sv-key" onClick={() => onEdit(k)}>
      <span className="sv-key-main">
        <code>{k.name}</code>
        {k.secret ? <span className={`sv-where${k.hosts.length === 0 ? " muted" : ""}`}>{where}</span> : null}
      </span>
      <span className={`sv-key-val${k.set ? "" : " unset"}`}>
        {k.secret ? (k.set ? t("Set") : t("Not set")) : (k.value ?? t("Not set"))}
      </span>
      <i className="hl-go" aria-hidden="true">
        ›
      </i>
    </button>
  );
}

function ImportSheet({
  open,
  onOpenChange,
  importEnv,
  toast,
  t,
}: Pick<Actions, "importEnv"> &
  Pick<ServicesProps, "toast" | "t"> & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const close = (): void => {
    setErr("");
    onOpenChange(false);
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const content = await file.text();
      setText(content);
      setErr("");
    } catch {
      setErr(t("Couldn’t read this file."));
    }
  };

  const submit = async (): Promise<void> => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const taken = await importEnv(text);
      if (taken === 0) {
        setErr(t("No variables found. Enter one KEY=VALUE per line."));
        return;
      }
      setText("");
      onOpenChange(false);
      toast(t("Imported {n, plural, one {# variable} other {# variables}}", { n: taken }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t("Import Environment Variables")}
      description={t("Enter one KEY=VALUE per line. # comments and export prefixes are supported. Imported keys stay on this device.")}
      closeLabel={t("Close")}
      dismissOutside={!text.trim()}
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          <Button variant="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
            {t("Choose File")}
          </Button>
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={close}>
              {t("Cancel")}
            </Button>
            <Button variant="primary" disabled={!text.trim() || busy} onClick={() => void submit()}>
              {t("Import")}
            </Button>
          </div>
        </div>
      }
    >
      <input ref={fileRef} type="file" accept=".env,.txt,text/plain" className="sv-file" tabIndex={-1} onChange={(e) => void onFile(e)} />
      <Textarea
        label={t(".env contents")}
        className="sv-mono"
        rows={6}
        placeholder={t("Paste the contents of a .env file")}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (err) setErr("");
        }}
      />
    </Sheet>
  );
}

function KeySheet({
  target,
  onClose,
  setKey,
  deleteKey,
  toast,
  t,
}: Pick<Actions, "setKey" | "deleteKey"> &
  Pick<ServicesProps, "toast" | "t"> & {
    readonly target: SourceKey | undefined;
    readonly onClose: () => void;
  }) {
  const [value, setValue] = useState(target && !target.secret ? (target.value ?? "") : "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  if (!target) return null;

  const where = target.hosts.length ? t("Sent only to {hosts}", { hosts: target.hosts.join("、") }) : t("Not sent anywhere");
  const status = target.secret ? (target.set ? t("Set (can’t be shown again)") : t("Not set")) : (target.value ?? t("Not set"));

  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || (target.secret && value === "")) return;
    setBusy(true);
    setErr("");
    try {
      await setKey(target.name, value);
      onClose();
      toast(t("Updated {name}", { name: target.name }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await deleteKey(target.name);
      onClose();
      toast(t("Deleted {name}", { name: target.name }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={target.name}
      closeLabel={t("Close")}
      className="sv-key-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>
            {confirmDelete ? t("Select again to delete") : t("Delete")}
          </Button>
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button variant="primary" type="submit" form={formId} disabled={busy || (target.secret && value === "")}>
              {t("Save")}
            </Button>
          </div>
        </div>
      }
    >
      <dl className="sv-meta-list">
        <div>
          <dt>{t("Status")}</dt>
          <dd>{status}</dd>
        </div>
        {target.secret ? (
          <div>
            <dt>{t("Allowed sites")}</dt>
            <dd>{where}</dd>
          </div>
        ) : null}
      </dl>
      <form id={formId} onSubmit={(e) => void save(e)}>
        <Input
          label={target.secret ? t("New key value") : t("Value")}
          className="sv-mono"
          type={target.secret ? "password" : "text"}
          autoComplete="off"
          placeholder={target.secret ? t("Enter a new key value") : t("Enter a new value")}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (err) setErr("");
          }}
        />
      </form>
    </Sheet>
  );
}

function platformTitle(platform: SocialPlatform): string {
  return { bsky: "Bluesky", farcaster: "Farcaster", x: "X", ins: "Instagram", fb: "Facebook", threads: "Threads" }[platform];
}

const PERSONAL_AI_PRESETS: readonly { readonly id: string; readonly label: string; readonly baseUrl: string; readonly model: string }[] = [
  { id: "ollama", label: "本机 Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:8b" },
  { id: "openrouter", label: "个人 OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.6" },
  { id: "deepseek", label: "个人 DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "openai", label: "个人 OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
];

function PersonalAiSheet({
  onOpenChange,
  current,
  usingPersonal = false,
  configurePersonalAi,
  clearPersonalAi,
  toast,
  t,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly current: PersonalAiConfig | undefined;
  readonly usingPersonal?: boolean;
  readonly configurePersonalAi: (input: PersonalAiInput) => Promise<void>;
  readonly clearPersonalAi?: () => Promise<void>;
  readonly toast: ServicesProps["toast"];
  readonly t: T;
}): ReactNode {
  const [label, setLabel] = useState(current?.label ?? "本机 Ollama");
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? "http://127.0.0.1:11434/v1");
  const [model, setModel] = useState(current?.model ?? "qwen3:8b");
  const [key, setKey] = useState("");
  const [activate, setActivate] = useState(usingPersonal);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const formId = useId();

  const applyPreset = (p: (typeof PERSONAL_AI_PRESETS)[number]): void => {
    setLabel(p.label);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setErr("");
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await configurePersonalAi({
        label,
        baseUrl,
        model,
        ...(key.trim() ? { key: key.trim() } : {}),
        activate,
      });
      setKey("");
      onOpenChange(false);
      toast(t("Saved personal AI source"));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const clear = async (): Promise<void> => {
    if (!clearPersonalAi || busy) return;
    setBusy(true);
    setErr("");
    try {
      await clearPersonalAi();
      onOpenChange(false);
      toast(t("Removed personal AI source"));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next && !busy) onOpenChange(false);
      }}
      title={t("Personal or Local AI Source")}
      description={t(
        "Keys and URLs stay on this device and are scoped strictly to the target hostname. Works offline with local Ollama without a city host.",
      )}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="sv-sheet-foot">
          {current && clearPersonalAi ? (
            <Button variant="danger" disabled={busy} onClick={() => void clear()}>
              {t("Remove Source")}
            </Button>
          ) : null}
          <div className="sv-sheet-end">
            <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              {t("Cancel")}
            </Button>
            <Button variant="primary" type="submit" form={formId} disabled={busy}>
              {t("Save Source")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="sv-presets">
        {PERSONAL_AI_PRESETS.map((p) => (
          <button key={p.id} type="button" className="sv-cat-chip" onClick={() => applyPreset(p)}>
            {p.label}
          </button>
        ))}
      </div>
      <form id={formId} className="sv-byok-form" onSubmit={(e) => void submit(e)}>
        <Input label={t("Source Name")} value={label} onChange={(e) => setLabel(e.target.value)} />
        <Input
          label={t("OpenAI-Compatible Base URL")}
          className="sv-mono"
          placeholder="http://127.0.0.1:11434/v1"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
        <Input
          label={t("Model Name")}
          className="sv-mono"
          placeholder="qwen3:8b"
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
        <Input
          label={current?.hasKey ? t("API Key (leave blank to keep existing)") : t("API Key (optional for local Ollama)")}
          className="sv-mono"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <label className="sv-check">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
          <span>{t("Use this personal key for AI on this device")}</span>
        </label>
      </form>
    </Sheet>
  );
}

function SocialRow({ item, href, t }: { readonly item: SocialAccountState; readonly href: string; readonly t: T }) {
  const title = platformTitle(item.platform);
  const sub = item.broken
    ? t("Authorization expired. Select to reconnect.")
    : item.on && item.account
      ? item.queued > 0
        ? t("Connected as @{handle} · {n} scheduled", { handle: item.account.handle, n: item.queued })
        : t("Connected as @{handle}", { handle: item.account.handle })
      : t("Not connected");
  return (
    <li className="sv-action-li">
      <a className="sv-action" href={href}>
        <span className="sv-row-main">
          <b>{title}</b>
          <span className={item.broken ? "sv-bad" : "sv-desc"}>{sub}</span>
        </span>
        <span className={`sv-key-val${item.on && !item.broken ? "" : " unset"}`}>
          {item.broken ? t("Reconnect needed") : item.on ? t("Connected") : t("Connect")}
        </span>
        <i className="hl-go" aria-hidden="true">
          ›
        </i>
      </a>
    </li>
  );
}
