type Phase = "loading" | "waiting" | "ready" | "failed";
type Failure = "decode" | "load" | "timeout";
const deferred: Array<{ frame: HTMLElement; start: () => void }> = [];
let nextImage = 0;
function advance() {
  let photo = deferred[nextImage];
  while (photo && photo.frame.getBoundingClientRect().top <= innerHeight) {
    photo.start();
    photo = deferred[++nextImage];
  }
}
function observeImage(frame: HTMLElement) {
  const original = frame.querySelector("img");
  const issue = frame.querySelector<HTMLElement>(".issue");
  if (!original || !issue) return;
  const src = original.src;
  let current: HTMLImageElement = original;
  let phase: Phase = "loading";
  const start = performance.now();
  let attempt = 0;
  let failures = 0;
  let timer: number | undefined;
  let near = original.loading === "eager";
  const change = (value: Phase, error?: Failure) => {
    phase = value;
    if (error) frame.dataset.lastError = error;
    frame.dataset.state = value;
    frame.dataset.attempts = String(attempt);
    frame.dataset.elapsedMs = String(Math.round(performance.now() - start));
    frame.setAttribute("aria-busy", String(value === "loading" || value === "waiting"));
    issue.hidden = value !== "failed";
    const detail = { phase, attempt, error, elapsedMs: Number(frame.dataset.elapsedMs), image: Number(frame.parentElement?.dataset.index) };
    window.dispatchEvent(new CustomEvent("pol:article-image", { detail }));
  };
  function watch(node: HTMLImageElement) {
    if (near && phase === "loading" && !timer) timer = window.setTimeout(() => miss(node, "timeout"), 15000);
  }
  function miss(node: HTMLImageElement, error: Failure) {
    if (node !== current || phase !== "loading") return;
    window.clearTimeout(timer);
    timer = undefined;
    if (navigator.onLine !== false && failures < 2) {
      change("waiting", error);
      timer = window.setTimeout(retry, failures++ === 0 ? 400 : 1400);
    } else change("failed", error);
  }
  async function loaded(node: HTMLImageElement) {
    if (node !== current || phase !== "loading") return;
    try {
      await node.decode?.();
      if (node !== current || phase !== "loading") return;
      if (!node.naturalWidth || !node.naturalHeight) return miss(node, "decode");
      window.clearTimeout(timer);
      change("ready");
    } catch {
      miss(node, "decode");
    }
  }
  function attach(node: HTMLImageElement) {
    attempt++;
    change("loading");
    node.addEventListener("load", () => void loaded(node), { once: true });
    node.addEventListener("error", () => miss(node, "load"), { once: true });
    watch(node);
  }
  function retry() {
    if (!frame.isConnected || phase === "ready") return;
    window.clearTimeout(timer);
    timer = undefined;
    const previous = current;
    current = previous.cloneNode(false) as HTMLImageElement;
    current.removeAttribute("src");
    current.loading = "eager";
    near = true;
    attach(current);
    const next = new URL(src);
    next.searchParams.set("retry", String(attempt));
    current.src = next.href;
    previous.replaceWith(current);
  }
  const resume = () => {
    if (phase !== "waiting" && phase !== "failed") return;
    failures = 0;
    retry();
  };
  issue.querySelector("button")?.addEventListener("click", resume);
  window.addEventListener("online", resume);
  attach(original);
  if (original.complete) {
    if (original.naturalWidth) void loaded(original);
    else miss(original, "load");
  }
  if (!near)
    deferred.push({
      frame,
      start() {
        if (phase !== "loading") return;
        near = true;
        current.loading = "eager";
        watch(current);
      },
    });
}
for (const frame of document.querySelectorAll<HTMLElement>("article .frame")) observeImage(frame);
const links = [...document.querySelectorAll<HTMLAnchorElement>("aside nav a")];
const targets = links.map((link) => document.getElementById(link.hash.slice(1)));
function markSection() {
  advance();
  const index = Math.max(
    0,
    targets.findLastIndex((section) => section && section.getBoundingClientRect().top < 144),
  );
  links.forEach((a, i) => {
    if (i === index) a.setAttribute("aria-current", "location");
    else a.removeAttribute("aria-current");
  });
}
for (const link of document.querySelectorAll("details a")) {
  link.addEventListener("click", () => {
    const menu = link.closest("details");
    if (menu) menu.open = false;
  });
}
window.addEventListener("resize", advance);
window.addEventListener("scroll", markSection, { passive: true });
markSection();
document.documentElement.dataset.polReady = "1";
