import { cell, type Source } from "@pol/app-kit/source";
import { domain } from "@pol/locale/words";
import {
  cityHost,
  type Identity,
  isAcceptedDid,
  isHandle,
  keyMessage,
  loginRequest,
  normalizeHandle,
  READY,
  readLoginRequest,
} from "@pol/zu";
import type { AccountItem, Asked, LoginRefusal, SameLogin, VerifiedCity } from "./model.ts";

const tId = domain("pol-identity");
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_POLL_MS = 300;

/** Exported key material handed to another verified Pol city on the same device. */
export interface ExportedHeld {
  readonly did: string;
  readonly secret: Uint8Array;
  readonly homeCity?: string;
  readonly vault?: Uint8Array;
}

/** Minimal window opener contract used by `/login`. */
export interface OpenerTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** Minimal popup window contract returned by `window.open`. */
export interface PopupWindow extends OpenerTarget {
  readonly closed: boolean;
}

/** Incoming `MessageEvent` shape observed by same-device login state machines. */
export interface IncomingMessage {
  readonly data: unknown;
  readonly origin: string;
  readonly source: unknown;
}

/** Subscribable window message bus. */
export type ListenMessages = (handler: (event: IncomingMessage) => void) => () => void;

interface VerifyCityEnv {
  readonly dev: boolean;
  readonly fetch?: typeof fetch;
  readonly resolveIdentity: (did: string) => Promise<Identity>;
  readonly timeoutMs?: number;
}

type CityCheckResult =
  | { readonly ok: true; readonly city: VerifiedCity }
  | { readonly ok: false; readonly why: Exclude<LoginRefusal, "framed" | "same-origin"> };

interface SameGiveEnv extends VerifyCityEnv {
  readonly ownHost: string;
  readonly isFramed: () => boolean;
  readonly opener: () => OpenerTarget | null | undefined;
  readonly close: () => void;
  readonly listen: ListenMessages;
  readonly accounts: () => Promise<{ readonly activeDid: string | undefined; readonly items: readonly AccountItem[] }>;
  readonly exportHeld: (did: string) => Promise<ExportedHeld | undefined>;
}

/** Controller for `/login` on the city that already holds the person's identity. */
export interface SameGiver {
  readonly asked: Source<Asked>;
  start(): () => void;
  select(did: string): void;
  give(): Promise<void>;
  refuse(): void;
}

interface SameReceiveEnv extends VerifyCityEnv {
  readonly ownHost: string;
  readonly devPort?: string;
  readonly listen: ListenMessages;
  readonly openWindow: (url: string) => PopupWindow | null;
  readonly resolveHandleDid: (handle: string, signal: AbortSignal) => Promise<string | undefined>;
  readonly accept: (bytes: Uint8Array, expectedDid: string | undefined) => Promise<string | undefined>;
  readonly pollMs?: number;
}

/** Controller for `/receive/city` on the city where the person wants to sign in. */
export interface SameReceiver {
  readonly state: Source<SameLogin>;
  readonly said: Source<string>;
  start(): () => void;
  find(input: string): Promise<void>;
  open(): void;
  backToEnter(): void;
}

interface ParsedSameTarget {
  readonly origin: string;
  readonly host: string;
  readonly hadScheme: boolean;
}

function isDevLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".localhost");
}

function originOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.origin === "null" ? undefined : parsed.origin;
  } catch {
    return undefined;
  }
}

function boundedSignal(timeoutMs: number, parent?: AbortSignal): AbortSignal {
  const timer = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timer]) : timer;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks whether `origin` is a valid origin permitted for same-device login (`https:`, plus localhost HTTP in `dev`). */
export function isAllowedLoginOrigin(origin: string, dev: boolean): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin || parsed.origin === "null") return false;
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "" || origin.endsWith("/")) return false;
  if (parsed.protocol === "https:") return true;
  if (dev && parsed.protocol === "http:" && isDevLocalHostname(parsed.hostname)) return true;
  return false;
}

/** Parses a city URL, domain, or handle entered by the person on `/receive/city`. */
export function parseSameTarget(input: string, dev: boolean, devPort = ""): ParsedSameTarget | undefined {
  const raw = input.trim().replace(/^@+/, "");
  if (raw === "") return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return undefined;
    }
    if (!isAllowedLoginOrigin(parsed.origin, dev)) return undefined;
    return { origin: parsed.origin, host: parsed.host.toLowerCase(), hadScheme: true };
  }
  const hostPart = (raw.split(/[/?#]/)[0] ?? "").toLowerCase();
  if (hostPart === "") return undefined;
  if (dev && /^(?:localhost|127\.0\.0\.1|[^:/]+\.localhost)(?::\d+)?$/.test(hostPart)) {
    const withPort = !hostPart.includes(":") && hostPart.endsWith(".localhost") && devPort !== "" ? `${hostPart}:${devPort}` : hostPart;
    const candidate = `http://${withPort}`;
    if (!isAllowedLoginOrigin(candidate, true)) return undefined;
    return { origin: candidate, host: hostPart, hadScheme: false };
  }
  if (!isHandle(hostPart)) return undefined;
  const normalized = normalizeHandle(hostPart);
  const candidate = `https://${normalized}`;
  if (!isAllowedLoginOrigin(candidate, dev)) return undefined;
  return { origin: candidate, host: normalized, hadScheme: false };
}

/** Verifies bidirectional correspondence between `${origin}/.well-known/pol-city` and PLC `#pol` (`type: "city"`). */
export async function verifyCityAt(origin: string, env: VerifyCityEnv, signal?: AbortSignal): Promise<CityCheckResult> {
  if (!isAllowedLoginOrigin(origin, env.dev)) return { ok: false, why: "unverified" };
  const doFetch = env.fetch ?? fetch;
  const timeoutMs = env.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let res: Response;
  try {
    res = await doFetch(`${origin}/.well-known/pol-city`, { signal: boundedSignal(timeoutMs, signal) });
  } catch {
    return { ok: false, why: "unreachable" };
  }
  if (!res.ok) return { ok: false, why: "unverified" };
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, why: "unverified" };
  }
  const did = isRecord(body) && typeof body.did === "string" ? body.did.trim() : "";
  if (!isAcceptedDid(did)) return { ok: false, why: "unverified" };
  const name = isRecord(body) && typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim() : undefined;
  let identity: Identity;
  try {
    identity = await env.resolveIdentity(did);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/404|not found|does not check|invalid|malformed|signature|cid/i.test(msg)) return { ok: false, why: "unverified" };
    return { ok: false, why: "unreachable" };
  }
  const endpoint = cityHost(identity);
  if (endpoint === undefined || originOf(endpoint) !== origin) return { ok: false, why: "unverified" };
  return {
    ok: true,
    city: {
      did,
      origin,
      site: new URL(origin).host,
      name,
    },
  };
}

async function fetchLoginPageUrl(
  origin: string,
  host: string,
  hadScheme: boolean,
  env: VerifyCityEnv,
  signal: AbortSignal,
): Promise<{ readonly ok: true; readonly url: string } | { readonly ok: false; readonly unreachable: boolean }> {
  const doFetch = env.fetch ?? fetch;
  const timeoutMs = env.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const candidates = [origin];
  if (!hadScheme && !host.includes(":")) {
    const labels = host.split(".");
    if (labels.length >= 3) {
      const parent = `https://${labels.slice(1).join(".")}`;
      if (isAllowedLoginOrigin(parent, env.dev) && parent !== origin) candidates.push(parent);
    }
  }
  let sawNetworkError = false;
  for (const base of candidates) {
    let res: Response;
    try {
      res = await doFetch(`${base}/.well-known/zu-login`, { signal: boundedSignal(timeoutMs, signal) });
    } catch {
      sawNetworkError = true;
      continue;
    }
    if (!res.ok) continue;
    const text = (await res.text().catch(() => "")).trim();
    const targetOrigin = originOf(text);
    if (targetOrigin !== undefined && isAllowedLoginOrigin(targetOrigin, env.dev)) {
      return { ok: true, url: text };
    }
  }
  return { ok: false, unreachable: sawNetworkError };
}

/** State machine for `/login` when opened by another Pol city on the same device. */
export function sameGiver(env: SameGiveEnv): SameGiver {
  const asked = cell<Asked>({ step: "opening" });
  let visit = 0;
  let ctrl: AbortController | undefined;
  let unlisten: (() => void) | undefined;
  let target: OpenerTarget | undefined;

  const cleanup = (): void => {
    ctrl?.abort();
    ctrl = undefined;
    unlisten?.();
    unlisten = undefined;
    target = undefined;
  };

  return {
    asked,
    start() {
      const mine = ++visit;
      cleanup();
      if (env.isFramed()) {
        asked.set({ step: "refused", origin: "", why: "framed" });
        return () => {
          if (visit === mine) visit++;
        };
      }
      const opener = env.opener();
      if (!opener) {
        asked.set({ step: "alone" });
        return () => {
          if (visit === mine) visit++;
        };
      }
      asked.set({ step: "opening" });
      void env
        .accounts()
        .then(({ activeDid, items }) => {
          if (mine !== visit) return;
          if (items.length === 0) {
            asked.set({ step: "none" });
            return;
          }
          const stopListening = env.listen((event) => {
            if (mine !== visit || event.source !== opener || !(event.data instanceof Uint8Array)) return;
            const req = readLoginRequest(event.data);
            if (!req) return;
            unlisten?.();
            unlisten = undefined;

            const lockedOrigin = event.origin;
            if (lockedOrigin === env.ownHost) {
              asked.set({ step: "refused", origin: lockedOrigin, why: "same-origin" });
              return;
            }
            if (!isAllowedLoginOrigin(lockedOrigin, env.dev)) {
              asked.set({ step: "refused", origin: lockedOrigin, why: "unverified" });
              return;
            }
            const candidates = req.did !== undefined ? items.filter((item) => item.did === req.did) : items;
            if (candidates.length === 0) {
              asked.set({ step: "none" });
              return;
            }
            asked.set({ step: "checking", origin: lockedOrigin });
            const checkCtrl = new AbortController();
            ctrl = checkCtrl;
            void verifyCityAt(lockedOrigin, env, checkCtrl.signal).then((checked) => {
              if (mine !== visit || checkCtrl.signal.aborted) return;
              if (!checked.ok) {
                asked.set({ step: "refused", origin: lockedOrigin, why: checked.why });
                return;
              }
              target = opener;
              const signedOut = activeDid === undefined;
              const selectedDid = !signedOut && candidates.some((item) => item.did === activeDid) ? activeDid : undefined;
              asked.set({
                step: "asked",
                city: checked.city,
                accounts: candidates,
                selectedDid,
                signedOut,
                giving: false,
              });
            });
          });
          unlisten = stopListening;
          asked.set({ step: "waiting" });
          opener.postMessage(READY, "*");
        })
        .catch(() => {
          if (mine === visit) asked.set({ step: "none" });
        });
      return () => {
        if (visit === mine) visit++;
        cleanup();
      };
    },
    select(did: string) {
      const snap = asked.getSnapshot();
      if (snap.step !== "asked" || snap.giving) return;
      if (!snap.accounts.some((item) => item.did === did)) return;
      asked.set({ ...snap, selectedDid: did });
    },
    async give() {
      const mine = visit;
      const snap = asked.getSnapshot();
      const to = target;
      if (snap.step !== "asked" || snap.giving || snap.selectedDid === undefined || !to) return;
      asked.set({ ...snap, giving: true });
      try {
        const held = await env.exportHeld(snap.selectedDid);
        if (mine !== visit) return;
        if (!held) {
          asked.set({ step: "none" });
          return;
        }
        to.postMessage(keyMessage(held.did, held.secret, held.homeCity, held.vault), snap.city.origin);
        env.close();
      } catch {
        if (mine === visit) asked.set({ ...snap, giving: false });
      }
    },
    refuse() {
      cleanup();
      env.close();
    },
  };
}

/** State machine for `/receive/city` to sign in via another Pol city already signed in on this browser. */
export function sameReceiver(env: SameReceiveEnv): SameReceiver {
  const state = cell<SameLogin>({ step: "enter", busy: false });
  const said = cell("");
  let visit = 0;
  let findCtrl: AbortController | undefined;
  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastLabel: string | undefined;

  const stopExchange = (): void => {
    unlisten?.();
    unlisten = undefined;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const cleanupAll = (): void => {
    findCtrl?.abort();
    findCtrl = undefined;
    stopExchange();
  };

  return {
    state,
    said,
    start() {
      const mine = ++visit;
      cleanupAll();
      lastLabel = undefined;
      state.set({ step: "enter", busy: false });
      said.set("");
      return () => {
        if (visit === mine) visit++;
        cleanupAll();
      };
    },
    async find(input: string) {
      const trimmed = input.trim();
      if (trimmed === "") {
        said.set(tId("Enter the city address or your handle."));
        return;
      }
      const parsed = parseSameTarget(trimmed, env.dev, env.devPort ?? "");
      if (!parsed) {
        said.set(tId("Enter a valid HTTPS city address or handle."));
        return;
      }
      if (parsed.origin === env.ownHost) {
        said.set(tId("This is the current city. Go back to choose another way to sign in."));
        return;
      }
      stopExchange();
      findCtrl?.abort();
      const ctrl = new AbortController();
      findCtrl = ctrl;
      const mine = visit;
      state.set({ step: "enter", busy: true });
      said.set("");
      try {
        const found = await fetchLoginPageUrl(parsed.origin, parsed.host, parsed.hadScheme, env, ctrl.signal);
        if (mine !== visit || ctrl.signal.aborted) return;
        if (!found.ok) {
          state.set({ step: "enter", busy: false });
          said.set(
            found.unreachable
              ? tId("Couldn’t reach that city. Check the address and your connection.")
              : tId("That address isn’t a registered Pol city."),
          );
          return;
        }
        const loginOrigin = originOf(found.url);
        if (loginOrigin === undefined) {
          state.set({ step: "enter", busy: false });
          said.set(tId("That address isn’t a registered Pol city."));
          return;
        }
        if (loginOrigin === env.ownHost) {
          state.set({ step: "enter", busy: false });
          said.set(tId("This is the current city. Go back to choose another way to sign in."));
          return;
        }
        const checked = await verifyCityAt(loginOrigin, env, ctrl.signal);
        if (mine !== visit || ctrl.signal.aborted) return;
        if (!checked.ok) {
          state.set({ step: "enter", busy: false });
          said.set(
            checked.why === "unreachable"
              ? tId("Couldn’t verify that city in the directory right now. Try again shortly.")
              : tId("That address isn’t a registered Pol city."),
          );
          return;
        }
        let expectedDid: string | undefined;
        let accountLabel: string | undefined;
        if (!parsed.hadScheme && parsed.host !== checked.city.site && isHandle(parsed.host)) {
          const handleDid = await env
            .resolveHandleDid(parsed.host, boundedSignal(env.timeoutMs ?? DEFAULT_TIMEOUT_MS, ctrl.signal))
            .catch(() => undefined);
          if (mine !== visit || ctrl.signal.aborted) return;
          if (handleDid === undefined) {
            state.set({ step: "enter", busy: false });
            said.set(tId("No identity has this handle"));
            return;
          }
          const handleDoc = await env.resolveIdentity(handleDid).catch(() => undefined);
          if (mine !== visit || ctrl.signal.aborted) return;
          if (handleDoc !== undefined && cityHost(handleDoc) === undefined) {
            expectedDid = handleDid;
            accountLabel = parsed.host;
          }
        }
        lastLabel = accountLabel;
        state.set({
          step: "ready",
          city: checked.city,
          loginUrl: found.url,
          expectedDid,
          accountLabel,
        });
      } catch {
        if (mine === visit && !ctrl.signal.aborted) {
          state.set({ step: "enter", busy: false });
          said.set(tId("Couldn’t reach that city. Check the address and your connection."));
        }
      }
    },
    open() {
      const snap = state.getSnapshot();
      if (snap.step !== "ready" && snap.step !== "waiting") return;
      stopExchange();
      const popup = env.openWindow(snap.loginUrl);
      if (!popup) {
        said.set(tId("Your browser blocked the pop-up window. Allow pop-ups and try again."));
        return;
      }
      const mine = visit;
      const { city, loginUrl, expectedDid } = snap;
      let accepting = false;
      let closedTicks = 0;
      said.set("");
      state.set({ step: "waiting", city, loginUrl, expectedDid });

      unlisten = env.listen((event) => {
        if (mine !== visit || event.source !== popup || event.origin !== city.origin) return;
        if (event.data === READY) {
          popup.postMessage(loginRequest(expectedDid), city.origin);
          return;
        }
        if (!(event.data instanceof Uint8Array) || accepting) return;
        accepting = true;
        stopExchange();
        void env
          .accept(event.data, expectedDid)
          .then((did) => {
            if (mine !== visit) return;
            if (did !== undefined) {
              state.set({ step: "done", did, city });
            } else {
              state.set({ step: "ready", city, loginUrl, expectedDid, accountLabel: lastLabel });
              said.set(tId("The received identity couldn’t be verified in the directory."));
            }
          })
          .catch(() => {
            if (mine !== visit) return;
            state.set({ step: "ready", city, loginUrl, expectedDid, accountLabel: lastLabel });
            said.set(tId("The received identity couldn’t be verified in the directory."));
          });
      });

      timer = setInterval(() => {
        if (mine !== visit || accepting) return;
        if (popup.closed) {
          closedTicks += 1;
          if (closedTicks >= 2) {
            stopExchange();
            state.set({ step: "ready", city, loginUrl, expectedDid, accountLabel: lastLabel });
            said.set(tId("The sign-in window was closed before finishing."));
          }
        } else {
          closedTicks = 0;
        }
      }, env.pollMs ?? DEFAULT_POLL_MS);
    },
    backToEnter() {
      stopExchange();
      findCtrl?.abort();
      findCtrl = undefined;
      state.set({ step: "enter", busy: false });
      said.set("");
    },
  };
}
