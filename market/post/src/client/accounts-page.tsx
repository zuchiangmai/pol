import type { InternalRoute } from "@pol/contract/routes";
import { lang } from "@pol/locale/words";
import { ChevronLeft, ExternalLink, Plus } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { EntityView, PostScope } from "../entities.ts";
import type {
  AccountOwner,
  ConnectPlatformInput,
  PlatformStatus,
  SetAccountGrantInput,
  SocialAccount,
  SocialGrantEntry,
  SocialGrantRole,
  SocialPlatform,
} from "../model.ts";
import type { PostTranslate } from "./loupe.tsx";
import { useZuPostConnection, type ZuPostExtensionChannel, type ZuPostExtensionLiveState } from "./zupost-bridge.ts";
import "./accounts-page.css";

const ZUPOST_STORE_URL = "https://chromewebstore.google.com/detail/zupost/mjbnpdpglidodmhpfkealfefkohbkobc";

type PlatformCardKey = "x" | "substack" | "linkedin" | "medium" | "bsky" | "threads" | "ins" | "fb" | "reddit" | "farcaster";
type ApiAuthMethod = "oauth" | "password" | "signer";

interface PlatformCardDef {
  readonly key: PlatformCardKey;
  readonly name: string;
  readonly apiPlatform?: SocialPlatform;
  readonly apiAuth?: ApiAuthMethod;
  readonly browserChannel?: string;
}

const PLATFORM_CARDS: readonly PlatformCardDef[] = [
  { key: "x", name: "X", apiPlatform: "x", apiAuth: "oauth", browserChannel: "x" },
  { key: "substack", name: "Substack", browserChannel: "substack" },
  { key: "linkedin", name: "LinkedIn", browserChannel: "linkedin" },
  { key: "medium", name: "Medium", browserChannel: "medium" },
  { key: "bsky", name: "Bluesky", apiPlatform: "bsky", apiAuth: "password", browserChannel: "bsky" },
  { key: "threads", name: "Threads", apiPlatform: "threads", apiAuth: "oauth", browserChannel: "threads" },
  { key: "ins", name: "Instagram", apiPlatform: "ins", apiAuth: "oauth", browserChannel: "instagram" },
  { key: "fb", name: "Facebook", apiPlatform: "fb", apiAuth: "oauth" },
  { key: "reddit", name: "Reddit", browserChannel: "reddit" },
  { key: "farcaster", name: "Farcaster", apiPlatform: "farcaster", apiAuth: "signer", browserChannel: "farcaster" },
];

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

function cardKeyForChannel(raw: string): PlatformCardKey | undefined {
  const key = raw.trim().toLowerCase();
  if (key === "x" || key === "x-article") return "x";
  if (key === "substack" || key === "substack-note") return "substack";
  if (key === "linkedin" || key === "linkedin-article") return "linkedin";
  if (key === "medium") return "medium";
  if (key === "bsky" || key === "bluesky") return "bsky";
  if (key === "threads") return "threads";
  if (key === "ins" || key === "instagram") return "ins";
  if (key === "fb" || key === "facebook") return "fb";
  if (key === "reddit") return "reddit";
  if (key === "farcaster") return "farcaster";
  return undefined;
}

function browserChannelMatchesScope(ch: ZuPostExtensionChannel, scope: PostScope): boolean {
  if (scope === "all" || !ch.entityScope) return true;
  const es = ch.entityScope.trim().toLowerCase();
  if (!es) return true;
  if (scope === "me" || scope === "") return es === "me" || es === "personal" || es.startsWith("me:");
  if (scope === "city") return es === "city" || es === "city:main";
  if (scope.startsWith("entity:")) {
    const entityKey = scope.slice("entity:".length).toLowerCase();
    return es === scope.toLowerCase() || es === entityKey;
  }
  return true;
}

function apiAccountsForScope(
  status: PlatformStatus | undefined,
  scope: PostScope,
  entityViews: readonly EntityView[],
): readonly SocialAccount[] {
  if (!status) return [];
  if (scope === "all") return status.accounts;
  if (scope === "city") return status.accounts.filter((a) => a.owner === "city");
  if (scope.startsWith("entity:")) {
    const ev = entityViews.find((v) => v.scope === scope);
    return (ev?.accounts ?? []).filter((a) => a.platform === status.platform);
  }
  return status.accounts.filter((a) => a.owner !== "city");
}

function activeRunCountOf(state: ZuPostExtensionLiveState): number {
  return state.runs.filter((r) =>
    r.targets.some((tg) => {
      const s = tg.state.toLowerCase();
      return !tg.publishedUrl && s !== "published" && s !== "sent" && s !== "done" && s !== "succeeded";
    }),
  ).length;
}

function apiMethodLabel(auth: ApiAuthMethod | undefined, t: PostTranslate): string {
  if (auth === "password") return t("API (App Password)");
  if (auth === "signer") return t("API (Signer)");
  return t("API (OAuth)");
}

function browserScopeLabel(entityScope: string | undefined, cityName: string | undefined, t: PostTranslate): string | undefined {
  if (!entityScope) return undefined;
  const es = entityScope.trim().toLowerCase();
  if (!es) return undefined;
  if (es === "me" || es === "personal" || es.startsWith("me:")) return t("Personal");
  if (es === "city" || es === "city:main") return cityName || t("City");
  if (es.startsWith("entity:")) return entityScope.slice("entity:".length);
  return entityScope;
}

function formatHandle(raw: string, fallback: string): string {
  const clean = raw.trim();
  if (!clean) return fallback;
  return clean.startsWith("@") ? clean : `@${clean}`;
}

type ConnectedCard =
  | {
      readonly key: string;
      readonly source: "api";
      readonly card: PlatformCardDef;
      readonly platform: SocialPlatform;
      readonly status: PlatformStatus | undefined;
      readonly account: SocialAccount;
      readonly grant: SocialGrantEntry | undefined;
    }
  | {
      readonly key: string;
      readonly source: "browser";
      readonly card: PlatformCardDef;
      readonly channel: ZuPostExtensionChannel;
    };

interface AccountsPageProps {
  readonly backLabel: string;
  readonly installed: boolean;
  readonly extensionState: ZuPostExtensionLiveState;
  readonly platforms: readonly PlatformStatus[];
  readonly entityViews: readonly EntityView[];
  readonly grants: readonly SocialGrantEntry[];
  readonly scope: PostScope;
  readonly cityName?: string;
  readonly canManageCity?: boolean;
  readonly me?: string | null;
  readonly residents?: readonly string[];
  readonly holders?: {
    readonly coordinator: readonly string[];
    readonly curator: readonly string[];
  };
  readonly nameOf?: (did: string) => string;
  readonly t: PostTranslate;
  readonly onBack: () => void;
  readonly onSelectScope: (scope: PostScope) => void;
  readonly onOpenZuPost: () => void;
  readonly onOpenZuPostChannels: (channel: string, complete: (ready: boolean) => void) => () => void;
  readonly onToast?: (text: string) => void;
  readonly onStartOAuth: (platform: SocialPlatform, owner: AccountOwner) => Promise<void>;
  readonly onConnectPassword: (platform: SocialPlatform, input: ConnectPlatformInput) => Promise<void>;
  readonly onDisconnect: (platform: SocialPlatform, account: SocialAccount) => Promise<void>;
  readonly onToggleTeamShare: (input: SetAccountGrantInput) => Promise<void>;
  readonly onRevokeGrant?: (input: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly account: string;
  }) => Promise<void>;
  readonly onGoEmbassy: (to: InternalRoute) => void;
}

export function AccountsPage(props: AccountsPageProps): ReactNode {
  const {
    backLabel,
    installed,
    extensionState,
    platforms,
    entityViews,
    grants,
    scope,
    cityName,
    canManageCity = false,
    me,
    residents = [],
    holders,
    nameOf,
    t,
    onBack,
    onSelectScope,
    onOpenZuPost,
    onOpenZuPostChannels,
    onToast,
    onStartOAuth,
    onConnectPassword,
    onDisconnect,
    onToggleTeamShare,
    onRevokeGrant,
    onGoEmbassy,
  } = props;

  const zupostCardRef = useRef<HTMLDivElement>(null);
  const { connected: zuPostConnected, status: zuPostStatus, recheck: recheckZuPost } = useZuPostConnection(installed, extensionState);
  const [credFormPlatform, setCredFormPlatform] = useState<SocialPlatform | null>(null);
  const [handleInput, setHandleInput] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [pdsInput, setPdsInput] = useState("");
  const [fidInput, setFidInput] = useState("");
  const [neynarKeyInput, setNeynarKeyInput] = useState("");
  const [errText, setErrText] = useState("");
  const [confirmDisconnectKey, setConfirmDisconnectKey] = useState("");
  const [openShareKey, setOpenShareKey] = useState("");
  const [shareRoles, setShareRoles] = useState<readonly SocialGrantRole[]>([]);
  const [shareMembers, setShareMembers] = useState<readonly string[]>([]);
  const [manualDidInput, setManualDidInput] = useState("");

  const ownerMode: "me" | "city" = scope === "city" || scope.startsWith("entity:") ? "city" : "me";
  const activeRuns = activeRunCountOf(extensionState);
  const totalRuns = extensionState.runs.length;
  const cityAccountCount = platforms.reduce((sum, p) => sum + p.accounts.filter((a) => a.owner === "city").length, 0);

  const countByPlatform = new Map<PlatformCardKey, number>();
  const connectedCards: ConnectedCard[] = [];
  for (const card of PLATFORM_CARDS) {
    const status = card.apiPlatform ? platforms.find((p) => p.platform === card.apiPlatform) : undefined;
    const apiAccounts = apiAccountsForScope(status, scope, entityViews);
    const browserChannels = extensionState.channels.filter(
      (ch) => ch.source !== "city" && cardKeyForChannel(ch.channel) === card.key && browserChannelMatchesScope(ch, scope),
    );
    countByPlatform.set(card.key, apiAccounts.length + browserChannels.length);
    for (const acc of apiAccounts) {
      if (!card.apiPlatform) continue;
      const platform = card.apiPlatform;
      const grant = grants.find((g) => g.platform === platform && g.account === acc.id);
      connectedCards.push({
        key: `api:${platform}:${acc.owner}:${acc.id}`,
        source: "api",
        card,
        platform,
        status,
        account: acc,
        grant,
      });
    }
    for (const ch of browserChannels) {
      connectedCards.push({
        key: `browser:${ch.id}`,
        source: "browser",
        card,
        channel: ch,
      });
    }
  }

  const [feedback, setFeedback] = useState<{ target: string; waiting: boolean }>();
  const cancelOpen = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancelOpen.current?.(), []);
  const zh = lang().startsWith("zh");
  const handleBrowserChannel = (channel?: string): void => {
    if (!channel) return;
    cancelOpen.current?.();
    if (!installed) {
      if (feedback?.waiting) setFeedback({ target: feedback.target, waiting: false });
      onToast?.(t("Install ZuPost to connect browser accounts."));
      zupostCardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      zupostCardRef.current?.focus?.({ preventScroll: true });
      return;
    }
    setFeedback({ target: channel, waiting: true });
    cancelOpen.current = onOpenZuPostChannels(channel, (ready) => {
      setFeedback(ready ? undefined : { target: channel, waiting: false });
      if (!ready) recheckZuPost();
    });
  };

  const startApiConnect = (
    platform: SocialPlatform,
    status: PlatformStatus | undefined,
    targetOwner: AccountOwner,
    cardName: string,
  ): void => {
    if (!status?.available) {
      onToast?.(t("Configure {platform} API on this city host to connect.", { platform: cardName }));
      return;
    }
    if (status.authKind === "oauth") {
      void onStartOAuth(platform, targetOwner);
    } else {
      setCredFormPlatform(platform);
      setErrText("");
    }
  };

  const handleConnectSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!credFormPlatform) return;
    setErrText("");
    try {
      await onConnectPassword(credFormPlatform, {
        kind: credFormPlatform === "farcaster" ? "signer" : "password",
        owner: ownerMode,
        handle: handleInput.trim(),
        secret: secretInput.trim(),
        ...(credFormPlatform === "bsky" && pdsInput.trim() ? { pds: pdsInput.trim() } : {}),
        ...(credFormPlatform === "farcaster" && fidInput.trim() ? { fid: fidInput.trim() } : {}),
        ...(credFormPlatform === "farcaster" && (neynarKeyInput.trim() || fidInput.trim())
          ? { apiKey: neynarKeyInput.trim() || secretInput.trim() }
          : {}),
      });
      setCredFormPlatform(null);
      setHandleInput("");
      setSecretInput("");
      setPdsInput("");
      setFidInput("");
      setNeynarKeyInput("");
    } catch (err) {
      setErrText(err instanceof Error ? err.message : String(err));
    }
  };

  const openShareDrawer = (accKey: string, grant: SocialGrantEntry | undefined): void => {
    if (openShareKey === accKey) {
      setOpenShareKey("");
      return;
    }
    setOpenShareKey(accKey);
    setShareRoles(grant?.roles ?? ["coordinator", "curator"]);
    setShareMembers(grant?.members ?? []);
    setManualDidInput("");
  };

  return (
    <div className="ps-accounts-page">
      <header className="ps-accounts-head">
        <button type="button" className="ps-ghost-btn" onClick={onBack}>
          <ChevronLeft size={17} aria-hidden="true" />
          <span>{backLabel}</span>
        </button>
        <h1>{t("Channel Accounts")}</h1>
        <button type="button" className="ps-accounts-secondary" onClick={() => onGoEmbassy("/embassy")}>
          <span>{t("Manage in Embassy")}</span>
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      </header>

      <main className="ps-accounts-body">
        <fieldset className="ps-scope-row" aria-label={t("Workspace")}>
          {canManageCity || entityViews.length > 0 ? (
            <button type="button" className="ps-scope-pill" aria-pressed={scope === "all"} onClick={() => onSelectScope("all")}>
              {t("All Accounts")}
            </button>
          ) : null}
          <button type="button" className="ps-scope-pill" aria-pressed={scope === "me" || scope === ""} onClick={() => onSelectScope("me")}>
            {t("Personal")}
          </button>
          {canManageCity ? (
            <button type="button" className="ps-scope-pill" aria-pressed={scope === "city"} onClick={() => onSelectScope("city")}>
              {cityName || t("City")} ({cityAccountCount})
            </button>
          ) : null}
          {entityViews.map((ev) => (
            <button
              key={ev.scope}
              type="button"
              className="ps-scope-pill"
              aria-pressed={scope === ev.scope}
              onClick={() => onSelectScope(ev.scope)}
            >
              {ev.entity.name} ({ev.accounts.length})
            </button>
          ))}
        </fieldset>

        <section className="ps-accounts-section" aria-labelledby="ps-connected-accounts">
          <div className="ps-section-head">
            <h2 id="ps-connected-accounts">
              {connectedCards.length > 0 ? t("Connected Accounts ({n})", { n: connectedCards.length }) : t("Connected Accounts")}
            </h2>
          </div>

          {connectedCards.length === 0 ? (
            <div className="ps-acct-empty-box">{t("No accounts connected yet. Choose a platform below to add one.")}</div>
          ) : (
            <div className="ps-account-card-grid">
              {connectedCards.map((entry) => {
                if (entry.source === "api") {
                  const { card, platform, status, account: acc, grant } = entry;
                  const isShared = Boolean(grant?.shared);
                  const accKey = `${platform}:${acc.owner}:${acc.id}`;
                  const shareOpen = openShareKey === accKey;
                  const eligibleResidents = residents.filter((did) => did && did !== me);
                  const cleanHandle = acc.handle.replace(/^@/, "");
                  const ownerLabel =
                    acc.owner === "city" ? cityName || t("City") : acc.owner === "delegated" ? t("Delegated") : t("Personal");

                  return (
                    <article
                      key={entry.key}
                      className="ps-account-card"
                      data-account-card="true"
                      data-platform={card.key}
                      data-source="api"
                    >
                      <div className="ps-account-card-top">
                        <span className="ps-account-card-platform">{card.name}</span>
                        <span className="ps-source-tag is-api">{t("API")}</span>
                      </div>

                      <div className="ps-account-card-id">
                        <span className="ps-acct-handle">
                          <span>@{cleanHandle}</span>
                          {acc.broken ? <span className="ps-acct-dot-alert" title={t("Authorization expired")} /> : null}
                        </span>
                        {acc.name && acc.name.toLowerCase() !== cleanHandle.toLowerCase() ? (
                          <span className="ps-acct-sub">{acc.name}</span>
                        ) : null}
                      </div>

                      <div className="ps-acct-meta">
                        <span className="ps-acct-pill">{ownerLabel}</span>
                        {isShared ? <span className="ps-acct-pill is-shared">{t("Shared")}</span> : null}
                        {acc.broken ? <span className="ps-acct-pill is-danger">{t("Expired")}</span> : null}
                      </div>

                      <div className="ps-acct-actions">
                        {acc.broken && acc.owner !== "delegated" ? (
                          <button
                            type="button"
                            className="ps-acct-chip-btn"
                            onClick={() => startApiConnect(platform, status, acc.owner, card.name)}
                          >
                            {t("Reconnect")}
                          </button>
                        ) : null}
                        {acc.owner !== "delegated" ? (
                          <>
                            <button
                              type="button"
                              className={`ps-acct-chip-btn${shareOpen || isShared ? " is-on" : ""}`}
                              onClick={() => openShareDrawer(accKey, grant)}
                            >
                              {t("Permissions…")}
                            </button>
                            {confirmDisconnectKey === accKey ? (
                              <>
                                <button type="button" className="ps-acct-chip-btn" onClick={() => setConfirmDisconnectKey("")}>
                                  {t("Cancel")}
                                </button>
                                <button
                                  type="button"
                                  className="ps-acct-chip-btn is-danger"
                                  onClick={() => {
                                    setConfirmDisconnectKey("");
                                    void onDisconnect(platform, acc);
                                  }}
                                >
                                  {t("Confirm Disconnect")}
                                </button>
                              </>
                            ) : (
                              <button type="button" className="ps-acct-chip-btn is-danger" onClick={() => setConfirmDisconnectKey(accKey)}>
                                {t("Disconnect")}
                              </button>
                            )}
                          </>
                        ) : null}
                      </div>

                      {shareOpen && acc.owner !== "delegated" ? (
                        <div className="ps-acct-drawer">
                          <div className="ps-acct-roles">
                            {(["coordinator", "curator"] as const).map((role) => {
                              const checked = shareRoles.includes(role);
                              return (
                                <label key={role}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => setShareRoles((prev) => (checked ? prev.filter((r) => r !== role) : [...prev, role]))}
                                  />
                                  <span>{role === "coordinator" ? t("Coordinator") : t("Curator")}</span>
                                </label>
                              );
                            })}
                          </div>

                          {eligibleResidents.length > 0 || shareMembers.length > 0 ? (
                            <div className="ps-acct-members">
                              {[...new Set([...eligibleResidents, ...shareMembers])].slice(0, 24).map((did) => {
                                const checked = shareMembers.includes(did);
                                const roleBadge = holders?.coordinator.includes(did)
                                  ? t("Coordinator")
                                  : holders?.curator.includes(did)
                                    ? t("Curator")
                                    : "";
                                const label = nameOf ? nameOf(did) : did.slice(0, 18);
                                return (
                                  <button
                                    key={did}
                                    type="button"
                                    className={`ps-acct-chip-btn${checked ? " is-on" : ""}`}
                                    onClick={() => setShareMembers((prev) => (checked ? prev.filter((m) => m !== did) : [...prev, did]))}
                                  >
                                    {checked ? "✓ " : "+ "}
                                    {label}
                                    {roleBadge ? ` · ${roleBadge}` : ""}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}

                          <div className="ps-acct-input-row">
                            <input
                              type="text"
                              className="ps-acct-input"
                              value={manualDidInput}
                              onChange={(e) => setManualDidInput(e.target.value)}
                              placeholder="did:zu:…"
                            />
                            <button
                              type="button"
                              className="ps-acct-chip-btn"
                              onClick={() => {
                                const cleanDid = manualDidInput.trim();
                                if (!cleanDid) return;
                                if (!shareMembers.includes(cleanDid)) setShareMembers((prev) => [...prev, cleanDid]);
                                setManualDidInput("");
                              }}
                            >
                              {t("Add")}
                            </button>
                          </div>

                          <div className="ps-acct-cred-actions">
                            {isShared ? (
                              <button
                                type="button"
                                className="ps-acct-chip-btn is-danger"
                                onClick={() => {
                                  if (onRevokeGrant) {
                                    void onRevokeGrant({ platform, owner: acc.owner, account: acc.id });
                                  } else {
                                    void onToggleTeamShare({
                                      platform,
                                      owner: acc.owner,
                                      account: acc.id,
                                      handle: acc.handle,
                                      name: acc.name,
                                      shared: false,
                                      members: [],
                                      roles: [],
                                    });
                                  }
                                  setOpenShareKey("");
                                }}
                              >
                                {t("Revoke All")}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="ps-accounts-cta"
                              onClick={() => {
                                const nextShared = shareRoles.length > 0 || shareMembers.length > 0;
                                void onToggleTeamShare({
                                  platform,
                                  owner: acc.owner,
                                  account: acc.id,
                                  handle: acc.handle,
                                  name: acc.name,
                                  shared: nextShared,
                                  members: shareMembers,
                                  roles: shareRoles,
                                });
                                setOpenShareKey("");
                              }}
                            >
                              {t("Save")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </article>
                  );
                }

                const { card, channel: ch } = entry;
                const scopeTag = browserScopeLabel(ch.entityScope, cityName, t);
                const displayHandle = formatHandle(ch.handle, ch.label || card.name);
                const subLabel =
                  ch.label && ch.label.toLowerCase() !== card.name.toLowerCase() && ch.label.toLowerCase() !== displayHandle.toLowerCase()
                    ? ch.label
                    : undefined;

                return (
                  <article
                    key={entry.key}
                    className="ps-account-card"
                    data-account-card="true"
                    data-platform={card.key}
                    data-source="browser"
                  >
                    <div className="ps-account-card-top">
                      <span className="ps-account-card-platform">{card.name}</span>
                      <span className="ps-source-tag is-browser">{t("Browser")}</span>
                    </div>

                    <div className="ps-account-card-id">
                      <span className="ps-acct-handle">
                        <span>{displayHandle}</span>
                      </span>
                      {subLabel ? <span className="ps-acct-sub">{subLabel}</span> : null}
                    </div>

                    {scopeTag ? (
                      <div className="ps-acct-meta">
                        <span className="ps-acct-pill">{scopeTag}</span>
                      </div>
                    ) : null}

                    <div className="ps-acct-actions">
                      <button type="button" className="ps-acct-chip-btn" onClick={() => handleBrowserChannel(ch.channel)}>
                        {t("Manage")}
                      </button>
                      <button type="button" className="ps-acct-chip-btn is-danger" onClick={() => handleBrowserChannel(ch.channel)}>
                        {t("Remove")}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="ps-accounts-section" aria-labelledby="ps-add-account">
          <div className="ps-section-head">
            <h2 id="ps-add-account">{t("Add Account")}</h2>
            <p className="ps-section-hint">
              {t("API accounts connect directly without ZuPost. You can bind multiple accounts on the same platform.")}
            </p>
          </div>

          {credFormPlatform ? (
            <form onSubmit={(e) => void handleConnectSubmit(e)} className="ps-acct-cred-card">
              <div className="ps-acct-cred-head">
                <strong>{t("Connect {platform}", { platform: PLATFORM_NAMES[credFormPlatform] })}</strong>
                <span className="ps-acct-pill">{ownerMode === "city" ? cityName || t("City") : t("Personal")}</span>
              </div>
              <div className="ps-acct-cred-fields">
                <input
                  type="text"
                  className="ps-acct-input"
                  value={handleInput}
                  onChange={(e) => setHandleInput(e.target.value)}
                  placeholder={credFormPlatform === "bsky" ? "alice.bsky.social" : "@handle"}
                />
                {credFormPlatform === "bsky" ? (
                  <input
                    type="url"
                    className="ps-acct-input"
                    value={pdsInput}
                    onChange={(e) => setPdsInput(e.target.value)}
                    placeholder={t("PDS URL (optional, defaults to https://bsky.social)")}
                  />
                ) : null}
                {credFormPlatform === "farcaster" ? (
                  <input
                    type="text"
                    className="ps-acct-input"
                    value={fidInput}
                    onChange={(e) => setFidInput(e.target.value)}
                    placeholder="FID"
                  />
                ) : null}
                <input
                  type="password"
                  className="ps-acct-input"
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  placeholder={
                    credFormPlatform === "bsky"
                      ? t("App Password")
                      : credFormPlatform === "farcaster"
                        ? t("Signer UUID")
                        : t("Token or Signer Key")
                  }
                />
                {credFormPlatform === "farcaster" ? (
                  <input
                    type="password"
                    className="ps-acct-input"
                    value={neynarKeyInput}
                    onChange={(e) => setNeynarKeyInput(e.target.value)}
                    placeholder={t("Neynar API key (optional if set by host)")}
                  />
                ) : null}
              </div>
              {errText ? <div className="ps-acct-cred-error">{errText}</div> : null}
              <div className="ps-acct-cred-actions">
                <button type="button" className="ps-accounts-secondary" onClick={() => setCredFormPlatform(null)}>
                  {t("Cancel")}
                </button>
                <button type="submit" className="ps-accounts-cta">
                  {t("Connect")}
                </button>
              </div>
            </form>
          ) : null}

          <div className="ps-platform-grid">
            {PLATFORM_CARDS.map((card) => {
              const status = card.apiPlatform ? platforms.find((p) => p.platform === card.apiPlatform) : undefined;
              const hasApi = Boolean(card.apiPlatform);
              const apiAvailable = Boolean(card.apiPlatform && status?.available);
              const feedbackHere = feedback && feedback.target === card.browserChannel;
              const hasBrowser = Boolean(card.browserChannel);
              const count = countByPlatform.get(card.key) ?? 0;
              const modeCapLabel = hasApi && hasBrowser ? t("API · Browser") : hasApi ? t("API only") : t("Browser only");

              return (
                <article key={card.key} className="ps-platform-card" data-platform={card.key}>
                  <div className="ps-platform-head">
                    <span className="ps-platform-title">
                      <strong>{card.name}</strong>
                      {count > 0 ? <span className="ps-platform-count">{count}</span> : null}
                    </span>
                    <span className="ps-platform-cap">{modeCapLabel}</span>
                  </div>

                  <div className="ps-platform-modes">
                    {card.apiPlatform ? (
                      <button
                        type="button"
                        className={`ps-add-btn is-api${apiAvailable ? "" : " is-unconfigured"}`}
                        data-mode="api"
                        data-api-ready={apiAvailable ? "true" : "false"}
                        aria-label={`${t("Add")} ${card.name} ${t("API")}`}
                        onClick={() => {
                          if (card.apiPlatform) startApiConnect(card.apiPlatform, status, ownerMode, card.name);
                        }}
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span>{apiMethodLabel(card.apiAuth, t)}</span>
                      </button>
                    ) : null}
                    {hasBrowser ? (
                      <button
                        type="button"
                        className="ps-add-btn is-browser"
                        data-mode="browser"
                        aria-label={`${t("Add")} ${card.name} ${t("Browser")}`}
                        onClick={() => handleBrowserChannel(card.browserChannel)}
                      >
                        <Plus size={14} aria-hidden="true" />
                        <span aria-live="polite">
                          {feedbackHere && feedback.waiting ? (zh ? "正在打开 ZuPost…" : t("Opening ZuPost…")) : t("Browser (ZuPost)")}
                        </span>
                      </button>
                    ) : null}
                  </div>
                  {feedbackHere && !feedback.waiting ? (
                    <p role="status" className="ps-section-hint">
                      {zh
                        ? "如果表单没打开，请刷新本页，或从工具栏打开 ZuPost，选择「渠道 → 添加渠道」。"
                        : t(
                            "If the form didn’t open, refresh this page or open ZuPost from the toolbar and choose Channels → Add Channel.",
                          )}
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>

        <section className="ps-accounts-section" aria-labelledby="ps-zupost-extension">
          <div className="ps-section-head">
            <h2 id="ps-zupost-extension">{t("ZuPost Extension")}</h2>
            <p className="ps-section-hint">{t("Optional — only needed for Browser mode. API accounts work without it.")}</p>
          </div>
          <div ref={zupostCardRef} tabIndex={-1} className="ps-setup-card" data-zupost-card="true">
            <div className="ps-setup-card-main">
              <strong>ZuPost</strong>
              {zuPostConnected ? (
                <>
                  {extensionState.version ? <span className="ps-setup-status is-ok">v{extensionState.version}</span> : null}
                  {activeRuns > 0 ? (
                    <span className="ps-setup-status is-active">{t("{n} active", { n: activeRuns })}</span>
                  ) : totalRuns > 0 ? (
                    <span className="ps-setup-status">{t("{n} runs", { n: totalRuns })}</span>
                  ) : (
                    <span className="ps-setup-status is-ok">{t("Connected")}</span>
                  )}
                </>
              ) : zuPostStatus === "connecting" ? (
                <span className="ps-setup-status is-active">{t("Connecting…")}</span>
              ) : zuPostStatus === "not_connected" ? (
                <span className="ps-setup-status is-active">{t("Not connected")}</span>
              ) : zuPostStatus === "checking" ? (
                <span className="ps-setup-status">{t("Checking…")}</span>
              ) : (
                <span className="ps-setup-status">{t("Not installed")}</span>
              )}
            </div>
            {zuPostConnected ? (
              <button type="button" className="ps-accounts-secondary" onClick={onOpenZuPost}>
                {t("Open Panel")}
              </button>
            ) : zuPostStatus === "not_connected" ? (
              <button
                type="button"
                className="ps-accounts-cta"
                onClick={() => {
                  onOpenZuPost();
                  recheckZuPost();
                }}
              >
                {t("Connect")}
              </button>
            ) : zuPostStatus === "not_installed" ? (
              <div className="ps-acct-actions">
                <button type="button" className="ps-accounts-secondary" onClick={recheckZuPost}>
                  {t("Check Again")}
                </button>
                <a className="ps-accounts-cta" href={ZUPOST_STORE_URL} target="_blank" rel="noopener noreferrer">
                  <span>{t("Install")}</span>
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
              </div>
            ) : null}
          </div>
        </section>
      </main>
    </div>
  );
}
