export const POL_CATALOG = "pol:generative-v1";
type Binding = { readonly "@path": string };
type Row = { readonly label: string; readonly value: number; readonly detail?: string };
type Value = string | readonly Row[];
type Option = { readonly value: string; readonly label: string; readonly detail?: string; readonly disabled?: boolean };
type Component =
  | {
      readonly id: string;
      readonly component: "Choices";
      readonly style: "cards" | "slots";
      readonly label: string;
      readonly options: readonly Option[];
      readonly value: Binding;
    }
  | { readonly id: string; readonly component: "Column"; readonly children: readonly string[] }
  | { readonly id: string; readonly component: "Text"; readonly text: Binding }
  | { readonly id: string; readonly component: "BarChart" | "Comparison"; readonly rows: Binding; readonly unit: string };

export interface SurfaceModel {
  readonly surfaceId: string;
  readonly components: ReadonlyMap<string, Component>;
  readonly data: ReadonlyMap<string, Value>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function only(o: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(o).every((k) => keys.includes(k));
}
function plain(x: unknown, max: number): x is string {
  return typeof x === "string" && !!x.trim() && x.length <= max && !/[\p{Cc}\p{Cf}<>]/u.test(x);
}
function key(x: unknown): x is string {
  return typeof x === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(x) && x !== "constructor" && x !== "prototype";
}
function path(x: unknown) {
  if (typeof x !== "string" || !x.startsWith("/") || !key(x.slice(1))) throw new Error("Unsupported binding");
  return x.slice(1);
}
function binding(x: unknown): Binding {
  if (!record(x) || !only(x, ["@path"])) throw new Error("Expected data reference");
  return { "@path": "/" + path(x["@path"]) };
}
function rowsOf(x: unknown): Row[] {
  if (!Array.isArray(x) || !x.length || x.length > 24) throw new Error("Unsupported series");
  const seen = new Set<string>();
  return x.map((row: unknown) => {
    if (
      !record(row) ||
      !only(row, ["label", "value", "detail"]) ||
      !plain(row.label, 80) ||
      seen.has(row.label) ||
      typeof row.value !== "number" ||
      !Number.isFinite(row.value) ||
      row.value < 0 ||
      row.value > Number.MAX_SAFE_INTEGER ||
      (row.detail !== undefined && !plain(row.detail, 140))
    )
      throw new Error("Unsupported row");
    seen.add(row.label);
    return { label: row.label, value: row.value, ...(row.detail ? { detail: row.detail } : {}) };
  });
}
function surfaceValue(x: unknown): Value {
  if (plain(x, 400)) return x;
  return rowsOf(x);
}
function model(raw: unknown) {
  if (!record(raw) || Object.keys(raw).length > 32) throw new Error("Expected data model");
  return new Map(Object.entries(raw).map(([name, value]) => [path("/" + name), surfaceValue(value)]));
}
function componentOf(x: unknown): Component {
  if (!record(x) || !key(x.id)) throw new Error("Missing component ID");
  const { component, id } = x;
  if (
    component === "Column" &&
    only(x, ["component", "id", "children"]) &&
    Array.isArray(x.children) &&
    x.children.length <= 32 &&
    x.children.every(key)
  )
    return { id, component, children: [...x.children] };
  if (
    component === "Choices" &&
    only(x, ["component", "id", "label", "style", "options", "value"]) &&
    plain(x.label, 160) &&
    (x.style === "cards" || x.style === "slots") &&
    Array.isArray(x.options) &&
    x.options.length > 0 &&
    x.options.length <= 24
  ) {
    const ids = new Set<string>();
    const options = x.options.map((o: unknown) => {
      if (
        !record(o) ||
        !only(o, ["value", "label", "detail", "disabled"]) ||
        !plain(o.value, 120) ||
        ids.has(o.value) ||
        !plain(o.label, 120) ||
        (o.detail !== undefined && !plain(o.detail, 140)) ||
        (o.disabled !== undefined && typeof o.disabled !== "boolean")
      )
        throw new Error("Unsupported option");
      ids.add(o.value);
      return { value: o.value, label: o.label, ...(o.detail ? { detail: o.detail } : {}), disabled: o.disabled === true };
    });
    return { id, component, options, label: x.label, style: x.style, value: binding(x.value) };
  }
  if (component === "Text" && only(x, ["component", "id", "text"])) return { id, component, text: binding(x.text) };
  if (
    (component === "BarChart" || component === "Comparison") &&
    only(x, ["component", "id", "rows", "unit"]) &&
    (x.unit === "" || plain(x.unit, 24))
  )
    return { id, component, rows: binding(x.rows), unit: x.unit };
  throw new Error("Unsupported component");
}
function merge(raw: unknown, prior?: ReadonlyMap<string, Component>) {
  if (!Array.isArray(raw) || raw.length > 32) throw new Error("Expected component list");
  const next = new Map(prior);
  const changed = new Set<string>();
  for (const entry of raw) {
    const c = componentOf(entry);
    if (changed.has(c.id)) throw new Error("Duplicate component");
    changed.add(c.id);
    next.set(c.id, c);
  }
  if (next.size > 32) throw new Error("Component limit");
  const seen = new Set<string>();
  function walk(id: string) {
    if (seen.has(id)) throw new Error("Repeated component");
    seen.add(id);
    const node = next.get(id);
    if (node?.component === "Column") node.children.forEach(walk);
  }
  walk("root");
  return next;
}

export function applySurface(current: SurfaceModel | undefined, message: unknown): SurfaceModel | undefined {
  if (!record(message) || message.version !== "1.0" || Object.keys(message).length !== 2) throw new Error("Unsupported envelope");
  const name = Object.keys(message).find((k) => k !== "version");
  const op = name && message[name];
  if (!record(op) || !plain(op.surfaceId, 256)) throw new Error("Missing surface");
  const surfaceId = op.surfaceId;
  if (
    name === "createSurface" &&
    !current &&
    op.catalogId === POL_CATALOG &&
    only(op, ["catalogId", "surfaceId", "dataModel", "components"])
  ) {
    return {
      surfaceId,
      components: merge(op.components === undefined ? [] : op.components),
      data: model(op.dataModel === undefined ? {} : op.dataModel),
    };
  }
  if (name === "deleteSurface" && only(op, ["surfaceId"])) return current?.surfaceId === surfaceId ? undefined : current;
  if (!current || current.surfaceId !== surfaceId) throw new Error("Surface mismatch");
  if (name === "updateComponents" && only(op, ["surfaceId", "components"]))
    return { ...current, components: merge(op.components, current.components) };
  if (name === "updateDataModel" && only(op, ["surfaceId", "path", "value"])) {
    if (op.path === undefined || op.path === "/") return { ...current, data: model(op.value === null ? {} : op.value) };
    const target = path(op.path);
    const data = new Map(current.data);
    if (op.value === null) data.delete(target);
    else data.set(target, surfaceValue(op.value));
    if (data.size > 32) throw new Error("Data limit");
    return { ...current, data };
  }
  throw new Error("Unsupported operation");
}

export function reportActivity(surfaceId: string, visual: unknown) {
  if (!record(visual) || !only(visual, ["kind", "rows", "unit"]) || (visual.kind !== "comparison" && visual.kind !== "chart")) return;
  const unit = visual.unit ?? "";
  if (unit !== "" && !plain(unit, 24)) return;
  try {
    const rows = rowsOf(visual.rows);
    const component = visual.kind === "comparison" ? "Comparison" : "BarChart";
    return {
      type: "ACTIVITY_SNAPSHOT",
      messageId: "a2ui-surface-" + surfaceId,
      activityType: "a2ui-surface",
      replace: true,
      content: {
        a2ui_operations: [
          {
            version: "1.0",
            createSurface: {
              surfaceId,
              catalogId: POL_CATALOG,
              components: [
                { id: "root", component: "Column", children: ["view"] },
                { id: "view", component, unit, rows: { "@path": "/rows" } },
              ],
              dataModel: { rows },
            },
          },
        ],
      },
    };
  } catch {
    return;
  }
}

export function readActivity(raw: unknown, surfaceId: string) {
  if (!record(raw) || raw.type !== "ACTIVITY_SNAPSHOT" || raw.activityType !== "a2ui-surface" || !record(raw.content)) return;
  const list = raw.content.a2ui_operations;
  if (!Array.isArray(list) || list.length > 64) return;
  let model: SurfaceModel | undefined;
  try {
    for (const op of list) {
      model = applySurface(model, op);
      if (model && model.surfaceId !== surfaceId) return;
    }
    return model;
  } catch {
    return;
  }
}

export function surfaceAction(surface: SurfaceModel, sourceComponentId: string, selection: string) {
  const view = surface.components.get(sourceComponentId);
  const rows = view && "rows" in view ? surface.data.get(path(view.rows["@path"])) : undefined;
  const allowed =
    view?.component === "Choices"
      ? view.options.some((o) => o.value === selection && !o.disabled)
      : rows && typeof rows !== "string" && rows.some((row) => row.label === selection);
  if (!allowed) throw new Error("Unavailable selection");
  return {
    version: "1.0",
    action: {
      name: "select",
      sourceComponentId,
      surfaceId: surface.surfaceId,
      timestamp: new Date().toISOString(),
      context: { selection },
    },
  };
}

export function requiresSecretInput(app: string, command: string) {
  return (
    (app === "echo" && command === "setProviderKey") ||
    (app === "embassy" && ["setKey", "setAppKeys", "setProviderCredentials", "saveCustomProvider"].includes(command))
  );
}

export type CardPhase = "selected" | "edited" | "cancelled" | "resumed" | "confirmed" | "failed" | "succeeded" | "uncertain";
export interface CardFeedback {
  readonly app: string;
  readonly command: string;
  readonly phase: CardPhase;
  readonly surface?: string;
  readonly action?: string;
  readonly choice?: string;
  readonly reason?: string;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
  readonly result?: Readonly<Record<string, string | number | boolean>>;
}

function safeText(raw: unknown, max = 128): raw is string {
  return (
    plain(raw, max) &&
    !/(?:\d{5,}:[\w-]{12,}|(?:bearer|token|password|secret|api[_-]?key)\s*[=: ]|https?:\/\/|^data:|[\w-]{44,})/i.test(raw)
  );
}

function valuesFor(raw: unknown, keys: readonly string[]) {
  const result: Record<string, string | number | boolean> = {};
  if (record(raw)) {
    for (const name of keys) {
      const v = raw[name];
      if (safeText(v) || typeof v === "boolean" || (typeof v === "number" && Number.isSafeInteger(v))) result[name] = v;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

export function sanitizeFeedback(raw: unknown): CardFeedback | undefined {
  if (!record(raw)) return;
  const { app, command, phase, surface, action, choice, reason } = raw;
  if (!key(app) || !key(command) || requiresSecretInput(app, command)) return;
  if (
    phase !== "selected" &&
    phase !== "edited" &&
    phase !== "cancelled" &&
    phase !== "resumed" &&
    phase !== "confirmed" &&
    phase !== "failed" &&
    phase !== "succeeded" &&
    phase !== "uncertain"
  )
    return;
  const telegram = app === "telegram";
  if (
    telegram &&
    !["connect", "create", "mode", "token", "claim", "prefs", "send", "configure", "edit", "disconnect", "compose", "resume"].includes(
      command,
    )
  )
    return;
  const values =
    app === "spaces" || app === "events"
      ? valuesFor(raw.values, [
          "title",
          "space",
          "event",
          "start",
          "end",
          "attendees",
          "cap",
          "plan",
          "approve",
          "scope",
          "checkin",
          "live",
          "allDay",
        ])
      : undefined;
  const result =
    !telegram && phase === "succeeded"
      ? valuesFor(raw.result, ["status", "standing", "state", "id", "code", "start", "end", "count", "booked"])
      : undefined;
  if (
    app === "events" &&
    command === "create" &&
    result &&
    record(raw.result) &&
    Array.isArray(raw.result.unfinished) &&
    raw.result.unfinished.length
  )
    result.status = "partial";
  return {
    app,
    command,
    phase,
    ...(!telegram && safeText(surface, 160) ? { surface } : {}),
    ...(!telegram && safeText(action, 80) ? { action } : {}),
    ...(!telegram && safeText(choice) ? { choice } : {}),
    ...(!telegram && key(reason) ? { reason } : {}),
    ...(values ? { values } : {}),
    ...(result ? { result } : {}),
  };
}

export interface QuestionStep {
  readonly prompt: string;
  readonly options: readonly string[];
}

export function readQuestionSteps(args: unknown): readonly QuestionStep[] | undefined {
  const line = (value: unknown, max: number): value is string =>
    typeof value === "string" && !!value.trim() && value.length <= max && !/[\p{Cc}\u2028\u2029]/u.test(value);
  if (
    !record(args) ||
    !only(args, ["prompt", "options", "steps", "waitForApps", "waitForFiles"]) ||
    !line(args.prompt, 240) ||
    !Array.isArray(args.steps) ||
    args.steps.length < 2 ||
    args.steps.length > 4
  )
    return;
  if ([args.options, args.waitForFiles, args.waitForApps].some((x) => x !== undefined && (!Array.isArray(x) || x.length))) return;
  const steps: QuestionStep[] = [];
  for (const step of args.steps) {
    if (
      !record(step) ||
      !only(step, ["prompt", "options"]) ||
      !line(step.prompt, 160) ||
      !Array.isArray(step.options) ||
      step.options.length < 2 ||
      step.options.length > 5
    )
      return;
    const prompt = step.prompt.trim();
    if (steps.some((s) => s.prompt === prompt)) return;
    const options: string[] = [];
    for (const o of step.options) {
      if (!line(o, 80) || options.includes(o.trim())) return;
      options.push(o.trim());
    }
    steps.push({ prompt, options });
  }
  return steps;
}
