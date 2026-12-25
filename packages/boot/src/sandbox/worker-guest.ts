export const GUEST_RUNTIME = String.raw`((send, setReceiver) => {
  const randomFill = typeof globalThis.crypto?.getRandomValues === "function"
    ? globalThis.crypto.getRandomValues.bind(globalThis.crypto)
    : null;
  const STRIP = [
    "fetch", "Request", "Response", "Headers", "FormData", "WebSocket", "EventSource",
    "XMLHttpRequest", "BroadcastChannel", "SharedArrayBuffer", "indexedDB", "caches",
    "navigator", "localStorage", "sessionStorage", "crypto", "Worker", "MessageChannel",
    "MessagePort", "importScripts"
  ];
  for (const k of STRIP) {
    try { Object.defineProperty(globalThis, k, { value: undefined, configurable: true }); Reflect.deleteProperty(globalThis, k); } catch {}
  }
  class SandboxError extends Error { constructor(m) { super(m); this.name = "SandboxError"; } }
  const CID_SYM = Symbol.for("pol.zu.cid");
  const B32 = "abcdefghijklmnopqrstuvwxyz234567";
  const b32 = (bytes) => {
    let out = "", bits = 0, val = 0;
    for (let i = 0; i < bytes.length; i++) {
      val = (val << 8) | bytes[i]; bits += 8;
      while (bits >= 5) { bits -= 5; out += B32[(val >>> bits) & 31]; }
    }
    if (bits > 0) out += B32[(val << (5 - bits)) & 31];
    return out;
  };
  const makeCid = (bytes) => {
    const copy = new Uint8Array(bytes);
    const text = "b" + b32(copy);
    return Object.freeze({ bytes: copy, [CID_SYM]: true, toString: () => text, toJSON: () => ({ $link: text }) });
  };
  const isCid = (v) => v !== null && typeof v === "object" && v.bytes instanceof Uint8Array && (v[CID_SYM] === true || v.constructor?.name === "Cid");
  const isPlainMap = (v) => {
    if (v === null || typeof v !== "object" || isCid(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  };
  const isWirePlainMap = (v) => {
    if (v === null || typeof v !== "object" || isCid(v)) return false;
    const proto = Object.getPrototypeOf(v);
    if (proto === Object.prototype || proto === null) return true;
    return typeof proto === "object" && Object.getPrototypeOf(proto) === null && proto.constructor?.name === "Object";
  };
  const toWire = (v) => {
    if (v === null || v === undefined || typeof v !== "object") return v;
    if (isCid(v)) return { $cid: new Uint8Array(v.bytes) };
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (v instanceof Map) return new Map([...v.entries()].map(([k, x]) => [toWire(k), toWire(x)]));
    if (v instanceof Set) return new Set([...v.values()].map(toWire));
    if (Array.isArray(v)) return v.map(toWire);
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = toWire(x);
    return o;
  };
  const fromWire = (v) => {
    if (v === null || v === undefined || typeof v !== "object") return v;
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (v instanceof Map) return new Map([...v.entries()].map(([k, x]) => [fromWire(k), fromWire(x)]));
    if (v instanceof Set) return new Set([...v.values()].map(fromWire));
    if (Array.isArray(v)) return v.map(fromWire);
    if (v.$cid && ArrayBuffer.isView(v.$cid) && Object.keys(v).length === 1) return makeCid(v.$cid);
    if (!isWirePlainMap(v)) return v;
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = fromWire(x);
    return o;
  };
  let depth = 0;
  const queue = new Set();
  const batch = (fn) => {
    depth += 1;
    try { return fn(); } finally {
      depth -= 1;
      if (depth === 0) {
        while (queue.size > 0) { const run = [...queue]; queue.clear(); for (const f of run) f(); }
      }
    }
  };
  const isSource = (v) => v !== null && typeof v === "object" && typeof v.getSnapshot === "function" && typeof v.subscribe === "function";
  const isMapField = (v) => isPlainMap(v) && v.type === "map";
  const isCommandSpec = (v) => isPlainMap(v) && typeof v.doc === "string" && (v.effect === "read" || v.effect === "write") && isMapField(v.args) && (v.ret === undefined || isMapField(v.ret)) && typeof v.run === "function";
  const isCommandMap = (v) => isPlainMap(v) && Object.values(v).every(isCommandSpec);
  const isModel = (v) => isPlainMap(v) && isPlainMap(v.sources) && Object.values(v.sources).every(isSource) && (v.tile === undefined || isSource(v.tile)) && (v.commands === undefined || isCommandMap(v.commands));
  const cell = (init) => {
    let cur = init;
    const subs = new Set();
    return {
      getSnapshot: () => cur,
      subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
      set: (next) => { if (!Object.is(cur, next)) { cur = next; batch(() => { for (const f of subs) queue.add(f); }); } }
    };
  };
  const derive = (sources, compute, equal = Object.is) => {
    let has = false, val, prev = [];
    const subs = new Set();
    let stops = [];
    const read = () => {
      const ins = sources.map((s) => s.getSnapshot());
      if (!has || ins.some((x, i) => !Object.is(x, prev[i]))) {
        const next = compute(...ins); prev = ins;
        if (!has || !equal(val, next)) { has = true; val = next; return true; }
      }
      return false;
    };
    return {
      getSnapshot: () => { read(); return val; },
      subscribe: (fn) => {
        if (subs.size === 0) {
          read();
          stops = [...new Set(sources)].map((s) => s.subscribe(() => { if (read()) batch(() => { for (const sub of subs) queue.add(sub); }); }));
        }
        subs.add(fn);
        return () => { subs.delete(fn); if (subs.size === 0) { for (const st of stops) st(); stops = []; } };
      }
    };
  };
  const v = (tag, props = {}, ...children) => ({ tag, props, children });
  const cls = (...names) => names.filter(Boolean).join(" ");
  const ui = Object.freeze({
    v,
    icon: (name) => v("icon", { name }),
    page: (head, ...body) => v(
      "div", { class: "k-page" },
      v("header", { class: "k-head" },
        head.back && v("button", { class: "k-back", title: "Back", onClick: head.back }, v("icon", { name: "i-left" })),
        v("div", { class: "k-title" }, v("h2", {}, head.title), head.sub && v("p", {}, head.sub)),
        head.actions && v("div", { class: "k-acts" }, head.actions)),
      ...body
    ),
    section: (title, ...children) => v("section", { class: "k-sec" }, title && v("h3", {}, title), ...children),
    tabs: (items, current, pick) => v("nav", { class: "k-tabs" }, ...items.map(([key, label]) => v("button", { class: cls(key === current && "on"), onClick: () => pick(key) }, label))),
    row: (r) => v("li", { class: cls("k-row", r.onClick && "tap"), ...(r.onClick ? { onClick: r.onClick } : {}) },
      r.lead !== undefined && v("div", { class: "k-lead" }, r.lead),
      v("div", { class: "k-main" }, v("b", {}, r.title), r.sub !== undefined && v("small", {}, r.sub)),
      r.end !== undefined && v("div", { class: "k-end" }, r.end)),
    list: (...rows) => v("ul", { class: "k-list" }, ...rows),
    card: (c) => v("article", { class: cls("k-card", c.onClick && "tap"), ...(c.onClick ? { onClick: c.onClick } : {}) },
      c.meta !== undefined && v("small", { class: "k-meta" }, c.meta),
      c.title !== undefined && v("h4", {}, c.title),
      c.body !== undefined && v("div", { class: "k-body" }, c.body),
      c.foot !== undefined && v("footer", {}, c.foot)),
    grid: (...cards) => v("div", { class: "k-grid" }, ...cards),
    empty: (text, action) => v("div", { class: "k-empty" }, v("p", {}, text), action),
    prose: (text) => v("div", { class: "k-prose" }, ...String(text).split(/\n{2,}/).filter((p) => p.trim() !== "").map((p) => v("p", {}, p))),
    chip: (text, tone = "plain") => v("span", { class: cls("k-chip", tone !== "plain" && tone) }, text),
    unsent: (item) => item.pending && v("span", { class: "unsent" }, v("span", { class: "off" }, "未发送"), v("span", { class: "on" }, "正在发送")),
    note: (text, tone = "plain") => v("p", { class: cls("k-note", tone !== "plain" && tone) }, text),
    needs: (service) => v("p", { class: "k-note warn" }, 'Requires the "' + service + '" service from this city.'),
    stat: (value, label) => v("div", { class: "k-stat" }, v("b", {}, value), v("small", {}, label)),
    stats: (...items) => v("div", { class: "k-stats" }, ...items),
    button: (label, onClick, options = {}) => v("button", { class: cls("k-btn", options.tone ?? "plain", options.small && "sm", options.net && "net"), onClick, ...(options.disabled ? { disabled: true } : {}) }, options.icon && v("icon", { name: options.icon }), label),
    actions: (...buttons) => v("div", { class: "k-actions" }, ...buttons),
    field: (label, control, hint) => v("label", { class: "k-field" }, v("span", {}, label), control, hint && v("small", {}, hint)),
    input: (value, onInput, options = {}) => v("input", { class: "k-input", value, onInput, type: options.type ?? "text", ...(options.placeholder ? { placeholder: options.placeholder } : {}) }),
    textarea: (value, onInput, placeholder) => v("textarea", { class: "k-input", value, onInput, ...(placeholder ? { placeholder } : {}) }),
    toggle: (label, checked, onToggle) => v("label", { class: "k-toggle" }, v("input", { type: "checkbox", checked, onToggle }), v("span", {}, label)),
    form: (...children) => v("div", { class: "k-form" }, ...children)
  });
  const EMPTY_CITY = Object.freeze({ did: "", label: "", me: undefined, residents: [], holders: { coordinator: [], curator: [], inviter: [] }, roles: [], resident: false, terms: [], loaded: false });
  const definePage = (ctx, options) => {
    const state = { ...options.state };
    let path = [];
    let go = () => {};
    let pending = 0;
    let failed;
    let active = true;
    const redraw = () => { if (active) ctx.views?.refresh(); };
    const cityDid = ctx.city?.now().did ?? "";
    if (ctx.city) void ctx.city.refresh().catch(() => undefined);
    const registered = options.units && ctx.projections ? options.units((u) => ctx.projections.register(u), cityDid) : {};
    const unitEntries = Object.values(registered);
    const stops = [];
    for (const unit of unitEntries) {
      stops.push(unit.subscribe(redraw));
      stops.push(unit.status.subscribe(redraw));
    }
    if (ctx.city?.source) stops.push(ctx.city.source.subscribe(redraw));
    ctx.effect(() => () => {
      active = false;
      for (const stop of stops) stop();
      for (const unit of unitEntries) unit.dispose();
    });
    const page = {
      state,
      get slices() {
        const out = {};
        for (const k of Object.keys(registered)) out[k] = registered[k].getSnapshot();
        return out;
      },
      get city() { return ctx.city?.source?.getSnapshot() ?? ctx.city?.now() ?? EMPTY_CITY; },
      get ready() { return unitEntries.every((u) => u.status.getSnapshot().ready); },
      get path() { return path; },
      get busy() { return pending > 0; },
      set: (patch) => { Object.assign(state, patch); redraw(); },
      go: (to) => go(to),
      run(work) {
        pending += 1; failed = undefined;
        void Promise.resolve().then(work).catch((err) => { failed = err instanceof Error ? err.message : String(err); }).then(() => { pending -= 1; redraw(); });
      }
    };
    ctx.views.register("app.page", (props) => {
      path = typeof props.path === "string" && props.path !== "" ? props.path.split("/") : [];
      if (typeof props.go === "function") go = props.go;
      return [failed === undefined ? null : ui.note(failed, "bad"), options.render(page)];
    });
  };
  const PAGE_SERVICES = Object.freeze(["views", "store", "city", "clock", "projections"]);
  const declareTypes = (list) => Object.freeze(list.map((d) => Object.freeze({ ...d })));
  const newKey = (now, seed = "") => {
    const t = Math.max(0, Math.floor(Number(now) || 0)).toString(36);
    let h = 2166136261;
    const s = String(seed);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return t + "-" + (h >>> 0).toString(36);
  };
  const makeSchema = (is, field) => (field !== undefined ? { is, field } : { is });
  const s = Object.freeze({
    string: (max = 20000) => makeSchema((x) => typeof x === "string" && x.length <= max, { type: "string" }),
    text: (max = 20000) => makeSchema((x) => typeof x === "string" && x.trim() !== "" && x.length <= max, { type: "string" }),
    number: () => makeSchema((x) => typeof x === "number" && Number.isFinite(x), { type: "any" }),
    int: () => makeSchema((x) => typeof x === "number" && Number.isSafeInteger(x), { type: "integer" }),
    boolean: () => makeSchema((x) => typeof x === "boolean", { type: "boolean" }),
    bytes: (max = 10000000) => makeSchema((x) => x instanceof Uint8Array && x.byteLength <= max, { type: "bytes" }),
    oneOf: (...values) => makeSchema((x) => typeof x === "string" && values.includes(x), { type: "string" }),
    array: (item, max = 1000) => makeSchema((x) => Array.isArray(x) && x.length <= max && x.every((i) => item.is(i)), item.field ? { type: "list", items: item.field } : { type: "list" }),
    optional: (inner) => makeSchema((x) => x === undefined || inner.is(x), inner.field),
    record: (item) => makeSchema((x) => isPlainMap(x) && Object.values(x).every((v) => item.is(v)), { type: "map" }),
    object: (shape) => {
      const fields = {};
      const req = [];
      for (const [k, prop] of Object.entries(shape)) {
        fields[k] = prop.field ?? { type: "any" };
        if (!prop.is(undefined)) req.push(k);
      }
      const field = { type: "map", ...(Object.keys(fields).length > 0 ? { fields } : {}), ...(req.length > 0 ? { req } : {}) };
      return {
        is: (x) => {
          if (!isPlainMap(x)) return false;
          return Object.entries(shape).every(([k, prop]) => prop.is(x[k]));
        },
        field,
        shape
      };
    },
    doc: (schema, doc) => ({ ...schema, field: { ...(schema.field ?? { type: "any" }), doc } })
  });
  const MALFORMED_MSG = "The content isn\u2019t in the right format.";
  const NOT_YET_MSG = "This action isn\u2019t supported yet.";
  const BROKEN_MSG = "Something went wrong here.";
  const SERVICE_FULL_MSG = "This service has reached its usage limit. Try again later.";
  const SAID = Object.freeze({
    offline: "You\u2019re offline.",
    timeout: "The city\u2019s server didn\u2019t respond in time.",
    busy: "The city\u2019s server is busy. It will try again automatically.",
    stale: "The city\u2019s records just changed. Try again.",
    full: "You\u2019ve used up your storage in this city.",
    big: "This is too large for the city to accept.",
    auth: "Sign in first.",
    unregistered: "This identity isn\u2019t registered. Register it again first.",
    registering: "Registering with PLC. Try again in a moment.",
    bad: "This entry isn\u2019t valid, so the city won\u2019t accept it.",
    deny: "The city doesn\u2019t accept this entry.",
    closed: "This city is closed and can only be viewed.",
    none: "The city doesn\u2019t offer this.",
    broken: BROKEN_MSG,
    needs_approval: "This action needs confirmation.",
    outcome_unknown: "The city\u2019s server didn\u2019t respond in time."
  });
  const WORD_CODE = Object.freeze({
    offline: "offline",
    timeout: "offline",
    busy: "unavailable",
    registering: "unavailable",
    stale: "conflict",
    full: "unavailable",
    big: "invalid",
    bad: "invalid",
    none: "not_found",
    broken: "unavailable",
    needs_approval: "needs_approval",
    outcome_unknown: "outcome_unknown"
  });
  const RETRYABLE_WORDS = new Set(["offline", "timeout", "busy", "stale", "registering"]);
  const fillWords = (str, values = {}) =>
    String(str).replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
  const refusal = (str, values = {}) => Object.assign(new Error(fillWords(str, values)), { words: { s: str, values } });
  const notYet = (detail) => Object.assign(new Error(detail), { words: { s: NOT_YET_MSG } });
  const malformed = (detail) => Object.assign(new Error(detail), { words: { s: MALFORMED_MSG } });
  const refused = (code, messageKey, field, nextStep) => ({
    ok: false,
    error: { code, retryable: false, messageKey, ...(field === undefined ? {} : { field }), ...(nextStep === undefined ? {} : { nextStep }) }
  });
  const guestActionError = (err) => {
    if (err && typeof err === "object") {
      const nextStep = typeof err.nextStep === "string" && err.nextStep !== "" ? err.nextStep : undefined;
      if (typeof err.word === "string" && err.word !== "") {
        const word = err.word;
        const messageKey = word === "full" && typeof err.service === "string" ? SERVICE_FULL_MSG : (SAID[word] ?? SAID.deny);
        return {
          code: WORD_CODE[word] ?? "forbidden",
          retryable: RETRYABLE_WORDS.has(word),
          messageKey,
          ...(nextStep !== undefined ? { nextStep } : {})
        };
      }
      if (err.words && typeof err.words === "object" && typeof err.words.s === "string" && err.words.s !== "") {
        const vals = err.words.values;
        const hasVals = vals && typeof vals === "object" && Object.keys(vals).length > 0;
        return {
          code: "conflict",
          retryable: false,
          messageKey: err.words.s,
          ...(hasVals ? { messageValues: vals } : {}),
          ...(nextStep !== undefined ? { nextStep } : {})
        };
      }
    }
    return { code: "unavailable", retryable: true, messageKey: BROKEN_MSG };
  };
  const defineCommands = (defs) => {
    const out = {};
    for (const [name, def] of Object.entries(defs)) {
      const argsSchema = def.args;
      const argsField = argsSchema ? argsSchema.field : { type: "map" };
      const retField = def.ret ? ("is" in def.ret ? def.ret.field : def.ret) : undefined;
      out[name] = Object.freeze({
        doc: String(def.doc ?? ""),
        effect: def.effect,
        args: argsField,
        ...(retField ? { ret: retField } : {}),
        ...(def.errs ? { errs: { ...def.errs } } : {}),
        ...(def.confirm !== undefined ? { confirm: def.confirm } : {}),
        async run(rawArgs, env) {
          const cand = rawArgs === undefined ? {} : rawArgs;
          if (!isPlainMap(cand)) {
            return refused("invalid", MALFORMED_MSG, undefined, "Pass an arguments object matching the command schema.");
          }
          for (const reqKey of argsField.req ?? []) {
            if (cand[reqKey] === undefined) {
              return refused("invalid", MALFORMED_MSG, reqKey, 'Pass a valid "' + reqKey + '" argument.');
            }
          }
          if (argsSchema && !argsSchema.is(cand)) {
            let badField;
            if (argsSchema.shape) {
              for (const [fk, prop] of Object.entries(argsSchema.shape)) {
                if (!prop.is(cand[fk])) { badField = fk; break; }
              }
            }
            return refused("invalid", MALFORMED_MSG, badField, badField ? 'Pass a valid "' + badField + '" argument.' : "Pass arguments matching the command schema.");
          }
          try {
            return await def.run(cand, env);
          } catch (err) {
            return { ok: false, error: guestActionError(err) };
          }
        }
      });
    }
    return Object.freeze(out);
  };
  const extractCommandDescriptors = (cmds) => {
    if (!cmds || typeof cmds !== "object" || Array.isArray(cmds)) return {};
    const out = {};
    for (const [k, spec] of Object.entries(cmds)) {
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
      if (typeof spec.doc !== "string" || (spec.effect !== "read" && spec.effect !== "write") || !isMapField(spec.args)) continue;
      out[k] = {
        doc: spec.doc,
        effect: spec.effect,
        args: JSON.parse(JSON.stringify(spec.args)),
        ...(isMapField(spec.ret) ? { ret: JSON.parse(JSON.stringify(spec.ret)) } : {}),
        ...(spec.errs && typeof spec.errs === "object" && !Array.isArray(spec.errs) ? { errs: JSON.parse(JSON.stringify(spec.errs)) } : {}),
        ...(spec.confirm ? { confirm: true } : {})
      };
    }
    return out;
  };
  const sourceMod = Object.freeze({ batch, cell, derive, isModel, isSource });
  const commandsMod = Object.freeze({ actionErrorOf: guestActionError, defineCommands, isCommandMap, isCommandSpec, refusal, refused });
  const refusalMod = Object.freeze({ MALFORMED: MALFORMED_MSG, NOT_YET: NOT_YET_MSG, fillWords, malformed, notYet, refusal });
  const treeMod = Object.freeze({ definePage, ui, v });
  const SHARED = Object.freeze({
    "@pol/contract/source": sourceMod,
    "@pol/contract/refusal": refusalMod,
    "@pol/app-kit/source": sourceMod,
    "@pol/app-kit/commands": commandsMod,
    "@pol/app-kit/refusal": refusalMod,
    "@pol/view": Object.freeze({ v }),
    "@pol/app-kit/tree": treeMod,
    "@pol/app-kit": Object.freeze({ PAGE_SERVICES, MALFORMED: MALFORMED_MSG, NOT_YET: NOT_YET_MSG, actionErrorOf: guestActionError, batch, cell, derive, fillWords, isModel, isSource, isCommandMap, isCommandSpec, malformed, notYet, refusal, refused, s, defineCommands, definePage, ui, v, declareTypes, newKey })
  });
  let pluginName = "app", plugin, rpcSeq = 1, cbSeq = 1, currentRoutePath = "";
  const pending = new Map(), domainEntries = new Map(), slotCbs = new Map(), registeredFns = new Map(), commandTable = new Map(), pendingSlots = [], liveUnits = new Set(), cleanups = [], serviceListeners = new Set(), fileListeners = new Set();
  let availableSvc = new Set();
  let cityCell = cell(EMPTY_CITY), clockOffsetMs = 0, zoneOffsetMin = 0, dayCell = cell([0, 86400000]);
  const CB_PROPS = new Set(["onClick", "onInput", "onToggle", "onFile"]);
  const encodeNode = (table, node) => {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((c) => encodeNode(table, c));
    if (typeof node.tag === "string") {
      const props = {};
      for (const [k, val] of Object.entries(node.props ?? {})) {
        if (val === undefined) continue;
        if (CB_PROPS.has(k) && typeof val === "function") { const id = cbSeq++; table.set(id, val); props[k] = { $cb: id }; }
        else props[k] = val;
      }
      return { tag: node.tag, props, children: Array.isArray(node.children) ? node.children.map((c) => encodeNode(table, c)) : [] };
    }
    return node;
  };
  const encodeView = (slot, view) => { const t = new Map(); slotCbs.set(slot, t); return encodeNode(t, view); };
  const rpc = (op, payload) => new Promise((resolve, reject) => {
    const id = rpcSeq++; pending.set(id, { resolve, reject });
    send({ kind: "rpc", id, op, payload: toWire(payload) });
  });
  const slotProps = (slot) => ({ path: currentRoutePath, go: (to) => send({ kind: "nav", slot, to: String(to) }) });
  const mountSlot = (rpcOp, slot, content) => {
    const isFn = typeof content === "function", reactive = isSource(content);
    if (isFn) registeredFns.set(slot, content);
    const snap = reactive ? content.getSnapshot() : isFn ? content(slotProps(slot)) : content;
    const p = rpc(rpcOp, { slot, view: encodeView(slot, snap) }).then(() => {
      const off = reactive ? content.subscribe(() => send({ kind: "slot.update", slot, view: encodeView(slot, content.getSnapshot()) })) : undefined;
      return () => { off?.(); registeredFns.delete(slot); };
    });
    pendingSlots.push(p);
    return () => { void p.then((stop) => stop()); };
  };
  const fillSlot = (slot, content) => mountSlot("slot.fill", slot, content);
  const registerSlot = (slot, fn) => mountSlot("slot.register", slot, fn);
  const matchesHeader = (h, f) => {
    if (!h || typeof h !== "object") return false;
    if (f.to !== undefined && h.to !== f.to) return false;
    if (f.by !== undefined && h.by !== f.by) return false;
    if (f.key !== undefined && h.key !== f.key) return false;
    if (typeof f.type === "string") {
      if (f.type.endsWith("/*")) {
        const prefix = f.type.slice(0, -1);
        if (typeof h.type !== "string" || !h.type.startsWith(prefix)) return false;
      } else if (h.type !== f.type) return false;
    }
    return true;
  };
  const registerUnit = (unit) => {
    const viewCell = cell(unit.view ? unit.view(unit.init()) : unit.init());
    const statusCell = cell({ ready: false, error: undefined });
    let disposed = false;
    const refreshUnit = () =>
      rpc("store.localQueryMany", { reads: unit.reads ?? [] }).then((records) => {
        if (disposed) return;
        let nextState = unit.init();
        const seen = new Set();
        for (const rec of Array.isArray(records) ? records : []) {
          if (!rec || !rec.header || !(unit.reads ?? []).some((f) => matchesHeader(rec.header, f))) continue;
          const k = rec.cid ? String(rec.cid) : JSON.stringify([rec.header.by, rec.header.type, rec.header.key, rec.header.at]);
          if (seen.has(k)) continue;
          seen.add(k);
          nextState = unit.apply(nextState, rec);
        }
        viewCell.set(unit.view ? unit.view(nextState) : nextState);
        statusCell.set({ ready: true, error: undefined });
      }).catch((err) => {
        if (!disposed) statusCell.set({ ready: true, error: err instanceof Error ? err.message : String(err) });
      });
    const onBatch = (headers) => {
      if (disposed || !Array.isArray(headers)) return;
      if (headers.some((h) => (unit.reads ?? []).some((f) => matchesHeader(h, f)))) void refreshUnit();
    };
    const entry = { onBatch, dispose: () => { disposed = true; liveUnits.delete(entry); } };
    liveUnits.add(entry);
    const bootPromise = refreshUnit();
    pendingSlots.push(bootPromise);
    return Object.freeze({
      getSnapshot: () => viewCell.getSnapshot(),
      subscribe: (fn) => viewCell.subscribe(fn),
      status: Object.freeze({ getSnapshot: () => statusCell.getSnapshot(), subscribe: (fn) => statusCell.subscribe(fn) }),
      settled: () => bootPromise.then(() => viewCell.getSnapshot()),
      dispose: () => entry.dispose()
    });
  };
  const sanitizeInject = (inj) => {
    if (Array.isArray(inj)) return inj.filter((x) => typeof x === "string");
    if (inj !== null && typeof inj === "object") {
      if ("required" in inj || "optional" in inj) {
        return {
          ...(inj.required !== undefined ? { required: inj.required } : {}),
          ...(inj.optional !== undefined ? { optional: inj.optional } : {})
        };
      }
      return Object.keys(inj);
    }
    return undefined;
  };
  const fail = (phase, err) => send({ kind: "error", phase, name: err && typeof err.name === "string" ? err.name : "Error", message: err && typeof err.message === "string" ? err.message : String(err) });
  setReceiver(async (msg) => {
    if (msg.kind === "eval") {
      pluginName = msg.name;
      Object.defineProperty(globalThis, "console", {
        value: Object.freeze({
          log: (...a) => send({ kind: "log", line: "[" + pluginName + "] " + a.map(String).join(" ") }),
          error: (...a) => send({ kind: "log", line: "[" + pluginName + "] error: " + a.map(String).join(" ") })
        }),
        configurable: true
      });
      try {
        const CHUNK_RE = /^\.\/[A-Za-z0-9_./-]+\.[cm]?js$/;
        const normChunk = (raw) => {
          if (typeof raw !== "string") return undefined;
          const t = raw.trim();
          if (t === "") return undefined;
          const p = t.startsWith("./") ? t : t.startsWith("/") || t.startsWith(".") ? t : "./" + t;
          if (!CHUNK_RE.test(p) || p.includes("..") || p.includes("//")) return undefined;
          return p;
        };
        const chunkSources = Object.create(null);
        if (msg.chunks && typeof msg.chunks === "object" && !Array.isArray(msg.chunks)) {
          for (const [k, src] of Object.entries(msg.chunks)) {
            const norm = normChunk(k);
            if (norm && typeof src === "string") chunkSources[norm] = src;
          }
        }
        const chunkExports = new Map();
        const evaluatingChunks = new Set();
        const req = Object.assign(
          (spec) => {
            if (Object.hasOwn(SHARED, spec)) return SHARED[spec];
            const norm = normChunk(spec);
            if (norm && Object.hasOwn(chunkSources, norm)) {
              if (chunkExports.has(norm)) return chunkExports.get(norm);
              if (evaluatingChunks.has(norm)) throw new SandboxError(pluginName + ": circular chunk import " + norm);
              evaluatingChunks.add(norm);
              try {
                const loaded = (0, eval)('"use strict";\n(\n' + chunkSources[norm] + "\n)");
                const mod = typeof loaded === "function" ? loaded(req) : loaded;
                chunkExports.set(norm, mod);
                return mod;
              } finally {
                evaluatingChunks.delete(norm);
              }
            }
            throw new SandboxError(pluginName + " may not import " + spec);
          },
          { async: async (spec) => req(spec) }
        );
        const factory = (0, eval)('"use strict";\n(\n' + msg.source + "\n)");
        if (typeof factory !== "function") throw new SandboxError(pluginName + ": a bundle evaluates to (require) => exports");
        const raw = factory(req);
        plugin = raw !== null && typeof raw === "object" && "default" in raw ? raw.default : raw;
        if (!(typeof plugin === "function" || (plugin !== null && typeof plugin === "object" && typeof plugin.apply === "function"))) throw new SandboxError(pluginName + " does not export a plugin");
        const rawGrants = plugin.grants;
        const grantsValid = rawGrants === undefined || (rawGrants !== null && typeof rawGrants === "object" && !Array.isArray(rawGrants));
        const rawTypes = plugin.types;
        const typesValid = rawTypes === undefined || Array.isArray(rawTypes);
        let staticCommands = {};
        if (plugin.commands !== null && typeof plugin.commands === "object" && !Array.isArray(plugin.commands)) {
          staticCommands = extractCommandDescriptors(plugin.commands);
          for (const [ck, cspec] of Object.entries(plugin.commands)) {
            if (isCommandSpec(cspec)) commandTable.set(ck, cspec);
          }
        }
        send({
          kind: "hello",
          inject: sanitizeInject(plugin.inject),
          grants: grantsValid && rawGrants ? JSON.parse(JSON.stringify(rawGrants)) : {},
          grantsValid,
          types: typesValid && Array.isArray(rawTypes) ? JSON.parse(JSON.stringify(rawTypes)) : [],
          typesValid,
          ...(Object.keys(staticCommands).length > 0 ? { commands: staticCommands } : {})
        });
      } catch (err) { fail("eval", err); }
    } else if (msg.kind === "reply") {
      const hit = pending.get(msg.id);
      if (!hit) return;
      pending.delete(msg.id);
      if (msg.ok) hit.resolve(fromWire(msg.value));
      else {
        const e = new Error(msg.message);
        e.name = msg.name || "Error";
        if (typeof msg.word === "string") e.word = msg.word;
        if (typeof msg.nextStep === "string") e.nextStep = msg.nextStep;
        if (typeof msg.service === "string") e.service = msg.service;
        hit.reject(e);
      }
    } else if (msg.kind === "source") {
      try {
        const entry = domainEntries.get(msg.name);
        if (entry) {
          const decoded = fromWire(msg.value);
          batch(() => {
            if (entry.kind === "single") entry.cell.set(decoded);
            else if (decoded && typeof decoded === "object") {
              for (const [k, c] of entry.fields) { if (k in decoded) c.set(decoded[k]); }
            }
          });
        }
        send({ kind: "ack", seq: msg.seq });
      } catch (err) { fail("source", err); }
    } else if (msg.kind === "city") {
      cityCell.set(fromWire(msg.value));
    } else if (msg.kind === "day") {
      dayCell.set(fromWire(msg.value));
    } else if (msg.kind === "batch") {
      const hdrs = fromWire(msg.headers);
      for (const u of liveUnits) u.onBatch(hdrs);
    } else if (msg.kind === "services/changed") {
      const svcName = "svc." + String(msg.service);
      if (msg.available === true) availableSvc.add(svcName);
      else if (msg.available === false) availableSvc.delete(svcName);
      for (const fn of [...serviceListeners]) fn(String(msg.service));
    } else if (msg.kind === "files/changed") {
      for (const fn of [...fileListeners]) fn(String(msg.cid));
    } else if (msg.kind === "route") {
      currentRoutePath = String(msg.path ?? "");
      for (const [slot, fn] of registeredFns) {
        send({ kind: "slot.update", slot, view: encodeView(slot, fn(slotProps(slot))) });
      }
    } else if (msg.kind === "cb") {
      try {
        const fn = slotCbs.get(msg.slot)?.get(msg.cb);
        send({ kind: "cb.reply", id: msg.id, ok: true, value: toWire(fn ? await fn(...fromWire(msg.args)) : undefined) });
      } catch (err) {
        send({ kind: "cb.reply", id: msg.id, ok: false, name: err && typeof err.name === "string" ? err.name : "Error", message: err && typeof err.message === "string" ? err.message : String(err) });
      }
    } else if (msg.kind === "cmd") {
      try {
        const spec = commandTable.get(String(msg.command));
        if (!spec) {
          send({ kind: "cmd.reply", id: msg.id, ok: true, value: toWire(refused("not_found", "The city doesn\u2019t offer this.", undefined, 'Unknown command "' + String(msg.command) + '".')) });
        } else {
          const out = await spec.run(fromWire(msg.args ?? {}));
          send({ kind: "cmd.reply", id: msg.id, ok: true, value: toWire(out) });
        }
      } catch (err) {
        send({ kind: "cmd.reply", id: msg.id, ok: false, name: err && typeof err.name === "string" ? err.name : "Error", message: err && typeof err.message === "string" ? err.message : String(err) });
      }
    } else if (msg.kind === "dispose") {
      for (const stop of cleanups.splice(0)) { try { stop(); } catch {} }
      send({ kind: "disposed" });
    } else if (msg.kind === "init") {
      try {
        if (msg.city) cityCell = cell(fromWire(msg.city));
        if (typeof msg.clockOffsetMs === "number") clockOffsetMs = msg.clockOffsetMs;
        if (typeof msg.zoneOffsetMin === "number") zoneOffsetMin = msg.zoneOffsetMin;
        if (Array.isArray(msg.day)) dayCell = cell(fromWire(msg.day));
        if (typeof msg.routePath === "string") currentRoutePath = msg.routePath;
        for (const [k, desc] of Object.entries(msg.domains ?? {})) {
          if (desc && desc.kind === "record" && desc.values && typeof desc.values === "object") {
            const fields = new Map();
            const obj = {};
            for (const [fk, fv] of Object.entries(desc.values)) {
              const fc = cell(fromWire(fv));
              fields.set(fk, fc);
              obj[fk] = Object.freeze({ getSnapshot: fc.getSnapshot, subscribe: fc.subscribe });
            }
            domainEntries.set(k, { kind: "record", fields, surface: Object.freeze(obj) });
          } else {
            const sc = cell(fromWire(desc?.value));
            domainEntries.set(k, { kind: "single", cell: sc, surface: Object.freeze({ getSnapshot: sc.getSnapshot, subscribe: sc.subscribe }) });
          }
        }
        const declaredSvc = new Set(Array.isArray(msg.declaredServices) ? msg.declaredServices : []);
        const optionalSvc = new Set(Array.isArray(msg.optionalServices) ? msg.optionalServices : []);
        availableSvc = new Set(Array.isArray(msg.availableServices) ? msg.availableServices : []);
        const registerCommands = (cmds) => {
          if (!cmds || typeof cmds !== "object" || Array.isArray(cmds)) throw new SandboxError("commands.register expects a CommandMap");
          for (const [ck, cspec] of Object.entries(cmds)) {
            if (!isCommandSpec(cspec)) throw new SandboxError("invalid command spec " + ck);
            commandTable.set(ck, cspec);
          }
          const p = rpc("commands.register", { commands: extractCommandDescriptors(cmds) });
          pendingSlots.push(p);
          return () => { for (const ck of Object.keys(cmds)) commandTable.delete(ck); };
        };
        const services = {
          commands: Object.freeze({ register: registerCommands }),
          data: Object.freeze({ read: (type) => rpc("data.read", { type }), write: (type, key, value) => rpc("data.write", { type, key, value }), remove: (type, key) => rpc("data.remove", { type, key }) }),
          keys: Object.freeze({ sign: (input, body) => rpc("keys.sign", { input, body }) }),
          store: Object.freeze({ query: (q) => rpc("store.query", { q }), localQuery: (q) => rpc("store.localQuery", { q }), write: (input) => rpc("store.write", { input }), remove: (input) => rpc("store.remove", { input }), verify: (header) => rpc("store.verify", { header }) }),
          projections: Object.freeze({ register: registerUnit }),
          city: Object.freeze({
            now: () => cityCell.getSnapshot(),
            refresh: (options) => rpc("city.refresh", { options }).then((next) => { if (next) cityCell.set(next); return cityCell.getSnapshot(); }),
            settled: () => rpc("city.settled", {}).then((next) => { if (next) cityCell.set(next); return cityCell.getSnapshot(); }),
            source: Object.freeze({ getSnapshot: () => cityCell.getSnapshot(), subscribe: (fn) => cityCell.subscribe(fn) })
          }),
          clock: Object.freeze({
            now: () => Date.now() + clockOffsetMs,
            zone: () => zoneOffsetMin,
            pause: (ms = 0) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0))),
            day: Object.freeze({ getSnapshot: () => dayCell.getSnapshot(), subscribe: (fn) => dayCell.subscribe(fn) })
          }),
          files: Object.freeze({
            put: (bytes, type) => rpc("files.put", { bytes, type }),
            read: (cid) => rpc("files.read", { cid }),
            state: (cid) => rpc("files.state", { cid }),
            watch: (fn) => { fileListeners.add(fn); return () => void fileListeners.delete(fn); }
          }),
          garden: Object.freeze({
            find: (name) => rpc("garden.find", { name }),
            of: (did) => rpc("garden.of", { did }),
            mine: () => rpc("garden.mine", {})
          }),
          random: Object.freeze({
            bytes: (count) => {
              const n = Math.max(0, Math.floor(Number(count) || 0));
              const out = new Uint8Array(n);
              if (randomFill && n > 0) randomFill(out);
              return out;
            }
          }),
          slots: Object.freeze({ fill: fillSlot }),
          views: Object.freeze({
            fill: fillSlot,
            register: registerSlot,
            refresh: () => {
              for (const [slot, fn] of registeredFns) send({ kind: "slot.update", slot, view: encodeView(slot, fn(slotProps(slot))) });
              void rpc("views.refresh", {});
            }
          }),
          provide: (name) => {
            if (typeof name === "string" && name.startsWith("model.")) {
              throw new SandboxError(pluginName + " is published by a third party: only pol's own apps hand a model to the page");
            }
            throw new SandboxError(pluginName + " may not provide " + String(name) + " from a worker");
          },
          effect: (fn) => {
            if (typeof fn !== "function") throw new SandboxError("effect expects a function");
            const stop = fn.call(undefined);
            if (typeof stop === "function") {
              cleanups.push(stop);
              return () => { const idx = cleanups.indexOf(stop); if (idx >= 0) cleanups.splice(idx, 1); stop.call(undefined); };
            }
            return () => {};
          },
          on: (event, listener) => {
            if (event !== "services/changed") throw new SandboxError("event " + String(event) + " is not offered to apps");
            if (typeof listener !== "function") throw new SandboxError("on expects a listener function");
            serviceListeners.add(listener);
            return () => serviceListeners.delete(listener);
          },
          once: (event, listener) => {
            if (event !== "services/changed") throw new SandboxError("event " + String(event) + " is not offered to apps");
            if (typeof listener !== "function") throw new SandboxError("once expects a listener function");
            const wrap = (s) => { serviceListeners.delete(wrap); listener(s); };
            serviceListeners.add(wrap);
            return () => serviceListeners.delete(wrap);
          }
        };
        const svcProxies = new Map();
        const ctx = new Proxy(Object.create(null), {
          get(_t, prop) {
            if (typeof prop !== "string") return undefined;
            if (Object.hasOwn(services, prop)) return services[prop];
            if (domainEntries.has(prop)) return domainEntries.get(prop).surface;
            if (prop.startsWith("svc.") && (declaredSvc.has(prop) || optionalSvc.has(prop))) {
              if (!availableSvc.has(prop) && optionalSvc.has(prop)) return undefined;
              let bridge = svcProxies.get(prop);
              if (!bridge) {
                bridge = Object.freeze({ call: (call, input) => rpc("svc.call", { service: prop, call, input }) });
                svcProxies.set(prop, bridge);
              }
              return bridge;
            }
            if (optionalSvc.has(prop)) return undefined;
            throw new SandboxError(pluginName + " did not inject " + prop);
          },
          set(_t, prop) { throw new SandboxError("ctx is read-only; cannot set " + String(prop)); },
          getPrototypeOf: () => null,
          ownKeys: () => []
        });
        await (typeof plugin === "function" ? plugin : plugin.apply.bind(plugin))(ctx, {});
        if (typeof plugin.commands === "function") {
          registerCommands(await plugin.commands(ctx));
        }
        await Promise.all(pendingSlots.splice(0));
        send({ kind: "ready" });
      } catch (err) { fail("apply", err); }
    }
  });
  send({ kind: "booted" });
})`;

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ?? 0);
  return btoa(bin);
}

/** Builds opaque-origin `<iframe sandbox="allow-scripts">` HTML that spawns an isolated Worker bridged over MessagePort. */
export function buildOpaqueSandboxHtml(runtimeJs: string = GUEST_RUNTIME): string {
  const workerScript = `const boot = ${runtimeJs};\nself.onmessage = (e) => { self.onmessage = null; const port = e.data.port; let recv = null; port.onmessage = (m) => { if (recv) recv(m.data); }; boot((msg) => port.postMessage(msg), (fn) => { recv = fn; }); };`;
  const inline = JSON.stringify(workerScript);
  const dataUrl = JSON.stringify(`data:text/javascript;base64,${toBase64Utf8(workerScript)}`);
  return [
    "<!doctype html>",
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; worker-src blob: data:; connect-src 'none'\">",
    "<script>",
    `let w = null; window.addEventListener("message", (e) => {`,
    `  if (e.data && e.data.kind === "port") {`,
    `    try {`,
    `      const u = URL.createObjectURL(new Blob([${inline}], { type: "text/javascript" }));`,
    `      w = new Worker(u); URL.revokeObjectURL(u);`,
    `    } catch {`,
    `      w = new Worker(${dataUrl});`,
    `    }`,
    `    w.postMessage({ port: e.data.port }, [e.data.port]);`,
    `  } else if (e.data && e.data.kind === "kill" && w) { w.terminate(); w = null; }`,
    `});`,
    "</script>",
  ].join("\n");
}
