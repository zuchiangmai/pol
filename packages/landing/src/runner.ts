// Landing overlay controller: coordinates quiet app-ground splash, bamboo-copter descent,
// entry-script retry recovery, and clean teardown without global mutable state.

import { SLOW_AFTER_MS, watchExit } from "./exit.ts";
import { type BootDicts, createLandingLocale, type LandingLocale } from "./l10n.ts";
import { isBrightColor, paletteFor, routeSegment, SEA, splashGroundFor } from "./palette.ts";
import {
  buildScene,
  clamp,
  drawAltars,
  drawBirds,
  drawBuilding,
  drawClouds,
  drawFlyer,
  drawSeaAndIsland,
  drawSky,
  drawTraffic,
  ease,
  lerp,
  type Scene,
  TAU,
} from "./scene.ts";
import { isBootFailed, isPageReady, markPerf, readBootProgress } from "./signals.ts";
import {
  createRetryGuard,
  type RetryGuard,
  readPolCity,
  readVisitState,
  resolveWhere,
  type StorageLike,
  safeStorage,
  type VisitState,
} from "./storage.ts";

export interface LandingOptions {
  readonly doc?: Document;
  readonly storage?: StorageLike | undefined;
  readonly session?: StorageLike | undefined;
  readonly bootDicts?: BootDicts | undefined;
  readonly reload?: () => void;
  readonly now?: () => Date;
}

interface RunnerDeps {
  readonly doc: Document;
  readonly storage: StorageLike | undefined;
  readonly locale: LandingLocale;
  readonly retry: RetryGuard;
  readonly visit: VisitState;
  readonly now: () => Date;
  readonly onDispose?: () => void;
}

/** Watches entry `<script type="module" src>` elements so a transient chunk fetch error reloads once. */
export function watchEntryScripts(doc: Document, retryOnce: () => boolean): () => void {
  const cleanups: (() => void)[] = [];
  for (const script of doc.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')) {
    const onError = (): void => {
      const why = `Entry module script failed to load: ${script.src}`;
      if (retryOnce()) console.warn(why);
      else console.error(why);
    };
    script.addEventListener("error", onError, { once: true });
    cleanups.push(() => script.removeEventListener("error", onError));
  }
  return () => {
    for (const off of cleanups) off();
  };
}

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const QUIET_BOOT = "pol:quiet-boot";
const QUIET_ROUTES = new Set(["new", "receive", "recover", "give", "link", "login", "join", "visit", "upgrade"]);

function takeQuietBoot(session: StorageLike | undefined): boolean {
  if (!session) return false;
  try {
    if (session.getItem(QUIET_BOOT) !== "1") return false;
    session.removeItem(QUIET_BOOT);
    return true;
  } catch {
    return false;
  }
}

function surfaceColor(): string {
  return typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-color-scheme: dark)").matches
    ? "#0C1117"
    : "#F7F6F2";
}

/** Runs the solid-color splash used for direct app routes, identity routes, quiet reloads, and /@name personal pages. */
function runQuiet(el: HTMLElement, color: string, deps: RunnerDeps, settleMs = 400): () => void {
  const { doc, locale, retry, onDispose } = deps;
  const root = doc.documentElement;
  el.replaceChildren();
  el.style.background = color;
  el.setAttribute("aria-label", locale.t("正在打开"));

  let deskAt = 0;
  let startAt = 0;
  let told = false;
  let left = false;
  let lastFrameAt = performance.now();
  let raf = 0;
  let removeTimer: ReturnType<typeof setTimeout> | undefined;

  const finish = (failed: boolean): void => {
    if (left) return;
    left = true;
    unwatch();
    cancelAnimationFrame(raf);
    onDispose?.();
    if (failed) retry.retryOnce();
    else retry.clearRetry();
    el.classList.add("gone");
    markPerf("landed");
    removeTimer = setTimeout(() => el.remove(), 400);
  };

  const unwatch = watchExit(
    {
      ready: () => isPageReady(root),
      failed: () => isBootFailed(root),
      lastFrameAt: () => lastFrameAt,
    },
    finish,
  );

  const check = (now: number): void => {
    if (left) return;
    lastFrameAt = performance.now();
    const failed = isBootFailed(root);
    if (!deskAt && isPageReady(root)) deskAt = now;
    const done = failed || (deskAt > 0 && now - deskAt >= settleMs);
    startAt ||= now;
    if (!done && !told && now - startAt > SLOW_AFTER_MS) {
      told = true;
      const line = doc.createElement("p");
      line.className = "landing-line";
      line.style.color = isBrightColor(color) ? "#14202B" : "#E6EDF3";
      line.textContent = locale.t("网络较慢，请稍候");
      el.append(line);
    }
    if (!done) {
      raf = requestAnimationFrame(check);
      return;
    }
    finish(failed);
  };

  raf = requestAnimationFrame(check);

  return () => {
    left = true;
    unwatch();
    cancelAnimationFrame(raf);
    if (removeTimer !== undefined) clearTimeout(removeTimer);
    onDispose?.();
    if (el.isConnected) el.remove();
  };
}

/** Runs pol's bamboo-copter descent animation over the island city. */
function runDescent(host: HTMLElement, fly: boolean, deps: RunnerDeps): () => void {
  const { doc, storage, locale, retry, visit, now: wallClock, onDispose } = deps;
  const root = doc.documentElement;
  if (!fly) markPerf("landing");

  const at = resolveWhere(storage, visit);
  const canvas = host.querySelector("canvas");
  const line = host.querySelector<HTMLElement>(".landing-line");
  if (!canvas || !line) {
    onDispose?.();
    return () => undefined;
  }

  // Obtain context without aborting early so watchExit still installs in canvas-less DOM environments.
  const g = canvas.getContext("2d");
  host.setAttribute("aria-label", locale.t(fly ? "正在切换城" : "正在打开"));
  const still = prefersReducedMotion();
  const P = paletteFor({ now: wallClock() });
  host.style.setProperty("--landing-line", P.line);
  root.dataset.landingNight = String(P.night);

  // Defer scene building until the second frame so the inline sky/sea gradient paints immediately.
  let sc: Scene | undefined;
  let dpr = 1;
  let built = false;
  let armed = false;

  const size = (): void => {
    dpr = Math.min(globalThis.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(globalThis.innerWidth * dpr);
    canvas.height = Math.round(globalThis.innerHeight * dpr);
    sc = buildScene(globalThis.innerWidth, globalThis.innerHeight, at);
  };
  const onResize = (): void => {
    if (built) size();
  };
  globalThis.addEventListener("resize", onResize);

  const start = performance.now();
  let last = start;
  let shown = fly ? 1 : 0;
  let alt = 1;
  let key = fly ? 1 : 0;
  let lastState = "";
  let failedAt = 0;
  let since = start;
  let lastP = 0;

  const minShow = fly ? 0 : visit.firstToday ? 650 : 350;
  let finaleAt = 0;
  let finaleAlt = 1;
  let finaleLen = 950;
  let skipped = false;

  const skip = (): void => {
    if (finaleAt) finaleAt = Math.min(finaleAt, performance.now() - finaleLen * 0.72);
    else skipped = true;
  };
  globalThis.addEventListener("pointerdown", skip);
  globalThis.addEventListener("keydown", skip);

  const lit: number[] = new Array<number>(12).fill(0);
  const streaks: [number, number, number][] = Array.from({ length: 14 }, () => [Math.random(), Math.random(), Math.random()]);
  let fx = 0;
  let fy = -80;

  const say = (text: string): void => {
    if (line.textContent !== text) line.textContent = text;
  };

  let lastFrameAt = performance.now();
  let raf = 0;
  let stopped = false;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    unwatch();
    cancelAnimationFrame(raf);
    globalThis.removeEventListener("resize", onResize);
    globalThis.removeEventListener("pointerdown", skip);
    globalThis.removeEventListener("keydown", skip);
    onDispose?.();
    delete root.dataset.landingNight;
    if (host.isConnected) host.remove();
    if (!fly) markPerf("landed");
  };

  const draw = (now: number): void => {
    if (!built) {
      if (!armed) {
        armed = true;
        raf = requestAnimationFrame(frame);
        return;
      }
      size();
      built = true;
      if (sc) fx = sc.cx;
    }
    if (!sc) {
      stop();
      return;
    }

    const dt = Math.min(0.05, (now - last) / 1000);
    const tm = still ? 0 : (now - start) / 1000;
    last = now;

    const progress = fly ? 1 : readBootProgress(root);
    const target = Number.isFinite(progress) ? clamp(progress) : shown;
    const ready = fly ? now - start > 700 : isPageReady(root);
    const failed = !fly && isBootFailed(root);
    const state = ready ? "ready" : failed ? "failed" : "arriving";

    if (state === "failed" && !failedAt) {
      failedAt = now;
      host.classList.add("gone");
      retry.retryOnce();
    }
    if (state === "ready" && lastState !== "ready" && !fly) {
      retry.clearRetry();
      // Pass clicks straight through to the ready page underneath while the descent finishes visually.
      host.style.pointerEvents = "none";
    }
    if (failedAt && now - failedAt > 500) {
      stop();
      return;
    }
    if (state !== lastState) since = now;
    lastState = state;

    if (state === "ready" && !finaleAt && (skipped || now - start >= minShow)) {
      finaleAt = now;
      finaleAlt = alt;
      finaleLen = still ? 250 : fly ? 500 + 700 * alt : visit.firstToday ? 620 + 180 * alt : 320;
      if (skipped) finaleAt -= finaleLen * 0.72;
      host.classList.add("landing-finale");
    }

    const p = finaleAt ? 1 : target;
    shown += (p - shown) * (1 - Math.exp(-dt * (still ? 60 : 3.5)));
    if (Math.abs(p - lastP) > 0.001) {
      lastP = p;
      since = now;
      // Re-check pol.city once boot advances so first-time visitors see their city name before landing.
      if (!fly && !at.name) at.name = readPolCity(storage)?.name ?? "";
    }
    const litCount = Math.round(shown * 12 - 0.3);
    for (let i = 0; i < 12; i++) if (i < litCount && !lit[i]) lit[i] = now;

    const k = finaleAt ? clamp((now - finaleAt) / finaleLen) : 0;
    const wantAlt = 1 - 0.55 * shown;
    if (!finaleAt) alt += (wantAlt - alt) * (1 - Math.exp(-dt * 2.5));
    const flying = finaleAt ? finaleAlt * (1 - ease.inOut(clamp(k / 0.6))) : alt;
    key += (1 - key) * (1 - Math.exp(-dt * 4));

    const base = Math.max(1.3, Math.min(sc.W, sc.H) / 330);
    const hoverY = sc.horizon * 0.42;
    const landY = sc.cy - 21 * base * 0.72;
    const entry = still ? 1 : ease.out(clamp((now - start) / 1100));
    const tx = sc.cx + Math.sin(tm * 0.6) * sc.W * 0.05 * flying;
    const ty = lerp(landY, hoverY, flying) + (still ? 0 : Math.sin(tm * 2.2) * 5 * flying);
    const nfx = lerp(sc.cx, tx, flying);
    const nfy = lerp(-90, ty, entry);
    const vx = (nfx - fx) / Math.max(dt, 0.001);
    fx = nfx;
    fy = nfy;
    const fs = base * lerp(0.72, 1.3, flying);

    const zoom = 1 + 0.05 * shown + (finaleAt && !still ? 0.5 * ease.in(clamp((k - 0.55) / 0.45)) : 0);
    if (finaleAt) host.style.opacity = String(1 - ease.inOut(clamp((k - 0.7) / 0.3)));

    if (!g) {
      stop();
      return;
    }

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSky(g, sc, P, tm);
    if (!still) drawClouds(g, sc, P, dt);
    drawBirds(g, sc, P, tm, still ? 0 : dt);
    g.save();
    g.translate(sc.cx, sc.cy);
    g.scale(zoom, zoom);
    g.translate(-sc.cx, -sc.cy);
    drawSeaAndIsland(g, sc, P, tm);
    drawTraffic(g, sc, P, tm, shown);
    drawAltars(g, sc, P, lit, now);

    // Flyer shadow grows darker and wider as altitude drops.
    g.fillStyle = P.night ? "rgba(0,0,0,.35)" : "rgba(20,32,43,.2)";
    g.globalAlpha = 0.25 + 0.75 * (1 - flying);
    g.beginPath();
    g.ellipse(lerp(sc.cx, fx, 0.4), sc.cy, (5 + 9 * (1 - flying)) * base, (5 + 9 * (1 - flying)) * base * sc.tilt, 0, 0, TAU);
    g.fill();
    g.globalAlpha = 1;

    // Three landing ripples expanding from the central plaza on touchdown.
    if (finaleAt && k > 0.58) {
      for (let i = 0; i < 3; i++) {
        const q = clamp((k - 0.58 - i * 0.07) / 0.4);
        if (q <= 0) continue;
        g.strokeStyle = SEA;
        g.globalAlpha = (1 - q) * 0.8;
        g.lineWidth = 2.4 * base * (1 - q * 0.5);
        g.beginPath();
        g.ellipse(sc.cx, sc.cy, sc.R * 0.5 * q, sc.R * 0.5 * q * sc.tilt, 0, 0, TAU);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    for (const b of sc.buildings) drawBuilding(g, b, P, tm, shown * 1.02);
    g.restore();

    if (!still && flying > 0.05) {
      const fall = finaleAt ? 2.2 : 0.6 + shown;
      g.strokeStyle = P.night ? "rgba(201,213,226,.35)" : "rgba(20,32,43,.18)";
      g.lineWidth = 1;
      for (const st of streaks) {
        st[1] = (st[1] - dt * 0.5 * fall + 1) % 1;
        const sx = fx + ((st[0] - 0.5) * 120 * fs) / base;
        const sy = fy + ((st[1] - 0.5) * 160 * fs) / base;
        g.globalAlpha = 0.6 * flying * Math.sin(st[1] * Math.PI);
        g.beginPath();
        g.moveTo(sx, sy);
        g.lineTo(sx, sy + ((8 + st[2] * 14) * fs) / base);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    drawFlyer(g, fx, fy, fs, tm, clamp(-vx / 900, -0.25, 0.25) + (still ? 0 : Math.sin(tm * 1.3) * 0.04 * flying), key, 0.6 + 0.4 * flying);

    const slow = !finaleAt && now - since > SLOW_AFTER_MS;
    // The opening line of the Republic (κατέβην χθὲς εἰς Πειραιᾶ): its first word is "went down", as the person here does.
    const opening = (): string =>
      at.name
        ? locale.t("我下到{city}", {
            city: at.name,
            $note:
              "仿《理想国》第一句（Κατέβην χθὲς εἰς Πειραιᾶ，「昨天，我下到比雷埃夫斯港」），港口换成这个人所在的城，不带「昨天」；保留「下去」这个动作",
          })
        : locale.t("昨天，我下到比雷埃夫斯港", {
            $note: "《理想国》第一句（Κατέβην χθὲς εἰς Πειραιᾶ）。用这门语言通行的译法，保留「下去」这个动作",
          });

    say(
      fly && !finaleAt
        ? at.name
          ? locale.t("下到{city}去", { city: at.name })
          : locale.t("回到自己的城")
        : finaleAt
          ? opening()
          : slow
            ? locale.t("网络较慢，请稍候")
            : opening(),
    );

    if (finaleAt && k >= 1) {
      stop();
      return;
    }
    raf = requestAnimationFrame(frame);
  };

  const frame = (now: number): void => {
    lastFrameAt = performance.now();
    try {
      draw(now);
    } catch (err) {
      console.error(err);
      stop();
    }
  };

  const unwatch = watchExit(
    {
      ready: fly ? () => performance.now() - start > 700 : () => isPageReady(root),
      failed: fly ? () => false : () => isBootFailed(root),
      lastFrameAt: () => lastFrameAt,
    },
    (failed) => {
      if (failed) {
        if (!failedAt) retry.retryOnce();
      } else if (!fly && lastState !== "ready") retry.clearRetry();
      stop();
    },
  );

  raf = requestAnimationFrame(frame);
  return stop;
}

/** Starts pol's pre-boot landing overlay on `#landing` and returns a cleanup function. */
export function startLanding(options: LandingOptions = {}): () => void {
  const doc = options.doc ?? globalThis.document;
  if (!doc) return () => undefined;

  const storage = options.storage ?? safeStorage("localStorage");
  const session = options.session ?? safeStorage("sessionStorage");
  const locale = createLandingLocale({ storage, bootDicts: options.bootDicts });
  locale.syncTitle(doc);
  const unlistenLocale = locale.listen();

  const retry = createRetryGuard(session, options.reload);
  const unwatchScripts = watchEntryScripts(doc, () => retry.retryOnce());
  const now = options.now ?? (() => new Date());
  const visit = readVisitState(storage, now());

  const host = doc.getElementById("landing");
  if (!host) {
    return () => {
      unlistenLocale();
      unwatchScripts();
    };
  }

  const cleanupHooks = (): void => {
    unlistenLocale();
    unwatchScripts();
  };

  const loc = doc.defaultView?.location ?? globalThis.location;
  const segment = loc ? routeSegment(loc.pathname, loc.hash) : "";
  const quietBoot = takeQuietBoot(session);
  const ground = loc ? splashGroundFor(loc.pathname, loc.hash) : undefined;
  const deps: RunnerDeps = { doc, storage, locale, retry, visit, now, onDispose: cleanupHooks };

  if (segment.startsWith("@") && ground) return runQuiet(host, ground, deps, 0);
  if (quietBoot || QUIET_ROUTES.has(segment) || segment === "app" || ground !== undefined) {
    return runQuiet(host, surfaceColor(), deps, 0);
  }
  return runDescent(host, false, deps);
}

/** Replays a short city-switch descent overlay programmatically without using globalThis. */
export function flyLanding(options: LandingOptions = {}): () => void {
  const doc = options.doc ?? globalThis.document;
  if (!doc || doc.getElementById("landing")) return () => undefined;

  const storage = options.storage ?? safeStorage("localStorage");
  const session = options.session ?? safeStorage("sessionStorage");
  const locale = createLandingLocale({ storage, bootDicts: options.bootDicts });
  const unlistenLocale = locale.listen();
  const retry = createRetryGuard(session, options.reload);
  const now = options.now ?? (() => new Date());
  const visit = readVisitState(storage, now());

  const el = doc.createElement("div");
  el.id = "landing";
  el.setAttribute("role", "status");
  el.setAttribute("aria-label", locale.t("正在切换城"));
  const canvas = doc.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const line = doc.createElement("p");
  line.className = "landing-line";
  el.append(canvas, line);
  doc.body.append(el);

  return runDescent(el, true, {
    doc,
    storage,
    locale,
    retry,
    visit,
    now,
    onDispose: unlistenLocale,
  });
}
