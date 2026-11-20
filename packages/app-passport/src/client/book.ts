// The booklet's leaves and how they turn. A leaf lies flat on the right
// (0 degrees) or turned over to the left (-180); in between it is cut into
// strips, each turned a little more than the one before, so the paper bends
// with the spine end trailing its free edge. The cover is one strip: stiff.
//
// React draws each leaf's flat faces (booklet.tsx); this module only moves
// them, inside the one box the booklet hands it through a ref: it reads the
// leaves from there, so after React drew them again the booklet calls `sync`.
// The strips are copies of the flat faces, made when a leaf starts to turn and
// thrown away when the faces change. It is imperative on purpose: sixteen
// strips a leaf, each turned a little more than the one before, sixty times a
// second, are written straight to their styles, as React would only redraw
// them (docs/前端质量标准.md item 6: a node is reached by a ref, and only this
// box's own).

/** How many strips a page is cut into while it turns. */
const STRIPS = 16;
/** How far, in degrees, the spine end trails the free edge at the middle of a turn. */
const BEND = 46;
/** How far, in degrees, a leaf's free edge lifts under a pointer that is about to turn it. */
const LIFT = 12;
/** How long, in milliseconds, the first leaf of a far turn is ahead of the last: the leaves between go close together. */
const RIFFLE = 640;

export interface BookOptions {
  /** Two pages lie open side by side; a leaf's back is a page too. */
  readonly wide: boolean;
  /** Told where the booklet is turning to, at the start of a turn and when it rests. */
  onTurn(turned: number): void;
  /** The closed cover was pressed, or Enter pressed on it: the booklet opens where its ribbon lies. */
  onOpen(): void;
}

export interface Book {
  /** How many leaves are turned over; 0 is the closed cover. */
  turned(): number;
  /** The most leaves that can be turned. */
  last(): number;
  /** Turns to `target` leaves turned. With a small `gap` the leaves go almost together, as a booklet opened at its ribbon. */
  go(target: number, gap?: number): void;
  /**
   * Lifts the free edge of the leaf a turn onward (`dir` 1) or back (-1) would move, or with `on` false lays it
   * down again: a pointer rests on what turns it. The cover is stiff and does not lift.
   */
  peek(dir: 1 | -1, on: boolean): void;
  /** Sets where the booklet is with no turning, as after its pages were drawn again. */
  set(turned: number): void;
  /** React drew the leaves again: read them and lay them as they were. */
  sync(): void;
  destroy(): void;
}

const out = (k: number): number => 1 - (1 - k) ** 3;
const inOut = (k: number): number => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

export function createBook(root: HTMLElement, options: BookOptions): Book {
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion:reduce)").matches;
  const wide = options.wide;
  let els: HTMLElement[] = [];
  let angle: number[] = [];
  /** Which way each leaf's paper bends: 1 turning onward, -1 turning back, eased between the two. */
  let bend: number[] = [];
  let built: boolean[] = [];
  let turned = 0;
  let busy = 0;
  let dead = false;
  /** The frame of a leaf's edge lifting or lying down again (peek); undefined when none is. */
  let lift: number | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  // The view may say the last turn is one sooner (data-last): a booklet lying open whose last leaf has a blank back.
  const last = (): number => {
    const most = wide ? els.length : Math.max(0, els.length - 1);
    const cap = Number(root.dataset.last);
    return root.dataset.last !== undefined && Number.isFinite(cap) ? Math.min(most, cap) : most;
  };
  const pageWidth = (): number => els[1]?.offsetWidth || els[0]?.offsetWidth || 1;

  /** Cuts leaf `i` into strips, each showing its part of the front and, behind it, of the back. */
  function build(i: number): void {
    const el = els[i];
    const segs = el?.querySelector<HTMLElement>(":scope > .pf-segs");
    if (!el || !segs) return;
    const n = i === 0 ? 1 : STRIPS;
    const lw = el.offsetWidth;
    const w = lw / n;
    const front = el.querySelector(":scope > .pf-ff > .pf-face");
    const back = el.querySelector(":scope > .pf-fb > .pf-face");
    segs.replaceChildren();
    for (let k = 0; k < n; k++) {
      const seg = document.createElement("div");
      seg.className = "pf-seg";
      seg.style.width = `${w + (n > 1 ? 0.5 : 0)}px`;
      const side = (cls: string, face: Element | null, left: number): HTMLElement => {
        const slice = document.createElement("div");
        slice.className = `pf-sl ${cls}`;
        const inner = document.createElement("div");
        inner.className = "pf-in";
        inner.style.width = `${lw}px`;
        inner.style.left = `${left}px`;
        // A copy to look at: nothing in it is pressed while the leaf turns.
        const copy = face ? (face.cloneNode(true) as HTMLElement) : document.createElement("div");
        if (!face) copy.className = i === 0 ? "pf-face pf-ep" : "pf-face pf-bk";
        copy.inert = true;
        inner.append(copy);
        const shade = document.createElement("i");
        shade.className = "pf-sh";
        slice.append(inner, shade);
        return slice;
      };
      seg.append(side("pf-sf", front, -k * w), side("pf-sk", back, -(lw - (k + 1) * w)));
      segs.append(seg);
    }
    built[i] = true;
  }

  /** The shadow a turning leaf casts on the page under it: it starts where the leaf's free edge is. */
  function cast(i: number, tipX: number | undefined, p: number): void {
    const W = pageWidth();
    const right = els[i + 1];
    const left = els[i - 1];
    const r =
      right && !right.classList.contains("pf-flip") && !right.classList.contains("pf-turned")
        ? right.querySelector<HTMLElement>(".pf-ff > .pf-cast")
        : null;
    const l =
      wide && left?.classList.contains("pf-turned") && !left.classList.contains("pf-flip")
        ? left.querySelector<HTMLElement>(".pf-fb > .pf-cast")
        : null;
    if (r) {
      const on = tipX !== undefined && tipX > 0;
      r.style.opacity = on ? String(Math.min(1, p * 6)) : "0";
      if (on) r.style.setProperty("--e", `${(tipX / W) * 100}%`);
    }
    if (l) {
      const on = tipX !== undefined && tipX < 0;
      l.style.opacity = on ? String(Math.min(1, (1 - p) * 6)) : "0";
      if (on) l.style.setProperty("--e", `${(-tipX / W) * 100}%`);
    }
  }

  /**
   * Lays leaf `i` with its free edge at `a` degrees (0 flat on the right, -180 turned over). `dir` is the way it is
   * moving (1 onward, -1 back): the spine end trails the edge on that side.
   */
  function setAngle(i: number, a: number, dir?: number): void {
    const el = els[i];
    if (!el) return;
    const p = -a / 180;
    angle[i] = a;
    if (i === 0) {
      root.style.setProperty("--open", String(p));
      // Closed, the booklet sits in the middle; as it opens it moves right to make room for the left page.
      root.style.transform = wide ? `translateX(${-(pageWidth() / 2) * (1 - p)}px)` : "";
    }
    if (p < 0.001 || p > 0.999) {
      el.classList.remove("pf-flip");
      el.classList.toggle("pf-turned", p > 0.5);
      el.style.zIndex = String(p > 0.5 ? i + 1 : els.length - i);
      el.style.visibility = !wide && p > 0.5 ? "hidden" : "";
      cast(i, undefined, p);
      return;
    }
    if (!el.classList.contains("pf-flip")) {
      if (!built[i]) build(i);
      el.classList.remove("pf-turned");
      el.classList.add("pf-flip");
      el.style.visibility = "";
      bend[i] = dir ?? (p < 0.5 ? 1 : -1);
    }
    if (dir) bend[i] = (bend[i] ?? dir) + (dir - (bend[i] ?? dir)) * 0.2;
    el.style.zIndex = String(p < 0.5 ? 300 - i : 200 + i);
    const segs = el.querySelector(":scope > .pf-segs")?.children;
    if (!segs) return;
    const n = segs.length;
    const w = el.offsetWidth / n;
    const B = n > 1 ? BEND * Math.sin(p * Math.PI) * (bend[i] ?? 1) : 0;
    let x = 0;
    let z = 0;
    for (let k = 0; k < n; k++) {
      const th = a + B - (n > 1 ? (B * k) / (n - 1) : 0);
      const r = (th * Math.PI) / 180;
      const c = Math.cos(r);
      const seg = segs[k] as HTMLElement;
      seg.style.transform = `translate3d(${x}px,0,${z}px) rotateY(${th}deg)`;
      // The light: a face turned away from the reader is darker.
      const front = seg.children[0]?.lastElementChild;
      const back = seg.children[1]?.lastElementChild;
      if (front instanceof HTMLElement) front.style.opacity = String(0.4 * (1 - c));
      if (back instanceof HTMLElement) back.style.opacity = String(0.34 * (1 + c));
      x += w * c;
      z -= w * Math.sin(r);
    }
    cast(i, x, p);
  }

  function tween(i: number, to: number, ms: number, ease: (k: number) => number, done?: () => void): void {
    const from = angle[i] ?? 0;
    const dir = to < from ? 1 : -1;
    const t0 = performance.now();
    busy++;
    const frame = (t: number): void => {
      if (dead) return;
      const k = ms <= 0 ? 1 : Math.min(1, (t - t0) / ms);
      setAngle(i, from + (to - from) * ease(k), dir);
      if (k < 1) requestAnimationFrame(frame);
      else {
        busy--;
        done?.();
      }
    };
    requestAnimationFrame(frame);
  }

  function rest(): void {
    els.forEach((_, i) => {
      setAngle(i, i < turned ? -180 : 0);
    });
    options.onTurn(turned);
  }

  function settle(): void {
    if (lift === undefined) return;
    cancelAnimationFrame(lift);
    lift = undefined;
  }

  function peek(dir: 1 | -1, on: boolean): void {
    if (busy || drag || still) return;
    const i = dir > 0 ? turned : turned - 1;
    if (i < 1 || i >= els.length || (dir > 0 && turned >= last())) return;
    const flat = dir > 0 ? 0 : -180;
    const to = on ? flat - dir * LIFT : flat;
    const from = angle[i] ?? flat;
    const t0 = performance.now();
    settle();
    const frame = (t: number): void => {
      if (dead) return;
      const k = Math.min(1, (t - t0) / 260);
      setAngle(i, from + (to - from) * out(k), on ? dir : -dir);
      lift = k < 1 ? requestAnimationFrame(frame) : undefined;
    };
    lift = requestAnimationFrame(frame);
  }

  function go(target: number, wanted = 150): void {
    const to = Math.max(0, Math.min(last(), target));
    if (busy) return;
    settle();
    if (to === turned) {
      // A lifted edge lies down again.
      rest();
      return;
    }
    const onward = to > turned;
    const n = Math.abs(to - turned);
    // Far away, the leaves go closer together: the whole turn takes a little over a second however many they are.
    const gap = n > 1 ? Math.min(wanted, RIFFLE / (n - 1)) : wanted;
    const ms = still ? 0 : wanted < 100 ? 880 : n > 1 ? 600 : 760;
    let left = n;
    for (let k = 0; k < n; k++) {
      const i = onward ? turned + k : turned - 1 - k;
      busy++;
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          busy--;
          tween(i, onward ? -180 : 0, ms * (i === 0 && wanted >= 100 ? 1.3 : 1), inOut, () => {
            if (--left) return;
            turned = to;
            rest();
          });
        },
        still ? 0 : k * gap,
      );
      timers.add(timer);
    }
    options.onTurn(to);
  }

  // ---- turning by hand ----

  let drag: { x: number; dir: number; i: number; block: boolean; lx: number; lt: number; v: number; p: number } | undefined;

  const down = (e: PointerEvent): void => {
    if (busy || (e.target as Element | null)?.closest("button, a, input, textarea, select, label")) return;
    settle();
    drag = { x: e.clientX, dir: 0, i: 0, block: false, lx: e.clientX, lt: performance.now(), v: 0, p: 0 };
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      // The pointer cannot be held (it is gone already): the leaf turns all the same.
    }
  };
  const move = (e: PointerEvent): void => {
    const d = drag;
    if (!d) return;
    const dx = e.clientX - d.x;
    const now = performance.now();
    if (!d.dir) {
      if (Math.abs(dx) < 5) return;
      d.dir = dx < 0 ? 1 : -1;
      d.i = d.dir > 0 ? turned : turned - 1;
      d.block = d.dir > 0 ? turned >= last() : turned <= 0;
    }
    d.v = (e.clientX - d.lx) / Math.max(1, now - d.lt);
    d.lx = e.clientX;
    d.lt = now;
    d.p = dx < 0 === d.dir > 0 ? Math.min(1, Math.abs(dx) / (pageWidth() * (wide ? 1.5 : 0.9))) : 0;
    const way = Math.abs(d.v) < 0.02 ? undefined : d.v < 0 ? 1 : -1;
    if (d.block) {
      // The last page lifts a little and no further.
      if (d.dir > 0 && els[turned]) setAngle(turned, -d.p * 18, 1);
      return;
    }
    setAngle(d.i, d.dir > 0 ? -180 * d.p : -180 * (1 - d.p), way);
  };
  const up = (e: PointerEvent): void => {
    const d = drag;
    if (!d) return;
    drag = undefined;
    if (!d.dir) {
      // A press with no drag: the right of the page turns onward, the left turns back; the closed cover opens.
      const r = root.getBoundingClientRect();
      const u = e.clientX - r.left;
      if (turned === 0) options.onOpen();
      else if (wide) go(turned + (u > r.width / 2 ? 1 : -1));
      else if (u > r.width * 0.6) go(turned + 1);
      else if (u < r.width * 0.3) go(turned - 1);
      return;
    }
    if (d.block) {
      if (d.dir > 0 && els[turned]) tween(turned, 0, 280, out, rest);
      return;
    }
    const done = settles(d.p, d.v, d.dir);
    const to = d.dir > 0 === done ? -180 : 0;
    tween(d.i, to, still ? 0 : 180 + (460 * Math.abs(to - (angle[d.i] ?? 0))) / 180, out, () => {
      if (done) turned += d.dir;
      rest();
    });
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key === "ArrowRight") go(turned + 1);
    else if (e.key === "ArrowLeft") go(turned - 1);
    else if (e.key === "Enter" && turned === 0 && e.target === root) options.onOpen();
  };
  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);
  root.addEventListener("keydown", key);

  function sync(): void {
    const found = [...root.querySelectorAll<HTMLElement>(":scope > .pf-leaf")];
    els = found;
    angle = found.map((_, i) => angle[i] ?? 0);
    bend = found.map((_, i) => bend[i] ?? 1);
    built = found.map(() => false);
    turned = Math.max(0, Math.min(last(), turned));
    if (!busy) rest();
  }
  sync();

  return {
    turned: () => turned,
    last,
    go,
    peek,
    set(t) {
      turned = Math.max(0, Math.min(last(), t));
      if (!busy) rest();
    },
    sync,
    destroy() {
      dead = true;
      settle();
      for (const timer of timers) clearTimeout(timer);
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", up);
      root.removeEventListener("pointercancel", up);
      root.removeEventListener("keydown", key);
    },
  };
}

/**
 * Whether a leaf let go of mid-turn goes on to the other side or falls back.
 * `progress` is how far it was dragged (0 to 1), `velocity` the finger's speed
 * in pixels per millisecond (negative moving left), `dir` the way the drag
 * began (1 onward, -1 back).
 */
export function settles(progress: number, velocity: number, dir: number): boolean {
  const flick = Math.abs(velocity) > 0.45 && velocity < 0 === dir > 0;
  return progress > 0.32 || flick;
}
