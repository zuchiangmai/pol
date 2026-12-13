import { displayValue, type Form } from "./forms.ts";
import { fit, footer, monochrome, pad, paint, panel, width, wrap } from "./screen.ts";
import type { Session } from "./session.ts";

function highlighted(row: string, selected: boolean, size: number): string {
  const line = (selected ? "› " : "  ") + row;
  return selected ? paint("select", pad(line, size)) : line;
}

function menu(session: Session, cols: number, rows: number): string[] {
  const labels = session.menuLabels;
  const height = rows >= labels.length + 8 ? labels.length + 2 : rows;
  const start = Math.max(0, session.menu - height + 3);
  const lines = labels
    .slice(start, start + height - 2)
    .map((label, i) => highlighted(fit(label, cols - 6), session.inMenu && start + i === session.menu, cols - 4));
  const body = panel("menu", cols, height, lines, session.inMenu ? "menu" : "box");
  if (height === rows) return body;
  const info = session.stats.map((line, i) => paint(i === 0 ? "page" : "bold", fit(line, cols - 4)));
  return [...body, ...panel("city", cols, rows - height, info)];
}

function formContent(form: Form, index: number, cols: number, rows: number): string[] {
  const size = cols - 4;
  const field = form.fields[index];
  const action = form.command.spec.effect === "write" ? "Review" : "Run";
  const height = rows - 4;
  const first = Math.max(0, Math.min(index - Math.floor(height / 2), form.fields.length + 1 - height));
  const lines = [paint("page", fit(form.command.spec.doc, size))];
  for (let i = first; i < first + height; i++) {
    const f = form.fields[i];
    if (f) {
      const name = fit(f.name + (f.required ? " *" : ""), Math.floor(size * 0.45));
      const value = fit(displayValue(f), size - width(name) - 4);
      lines.push(highlighted(pad(name, size - width(value) - 2) + value, i === index, size));
    } else if (i === form.fields.length) {
      lines.push(highlighted(action, i === index, size));
    } else lines.push("");
  }
  const hint = field ? [field.type, field.hint].filter(Boolean).join(" · ") : form.title;
  lines.push(paint("muted", fit(hint, size)));
  return panel(form.title, cols, rows, lines, "menu");
}

function content(session: Session, cols: number, rows: number): string[] {
  const { current, prompt, inMenu, pending } = session;
  const { page } = current;
  const size = cols - 4;
  const height = rows - 2;
  const title = page.title.toLowerCase();
  const tone = inMenu ? "box" : "menu";
  if (page.kind === "form") return formContent(page, current.selection, cols, rows);
  if (page.kind === "detail") {
    const [first, ...details] = page.lines;
    const lines = [
      ...wrap(page.title, size).map((s) => paint("bold", s)),
      "",
      ...wrap(first ?? "", size).map((s) => paint("page", s)),
      ...details.flatMap((s) => ["", ...wrap(s, size)]),
    ];
    current.selection = Math.min(current.selection, Math.max(0, lines.length - height));
    return panel(
      lines.length > height ? `detail · ${current.selection + 1}/${lines.length - height + 1}` : "detail",
      cols,
      rows,
      lines.slice(current.selection, current.selection + height),
      tone,
    );
  }
  const items = session.items;
  const index = prompt?.kind === "filter" ? 0 : current.selection;
  const filter = prompt?.kind === "filter" ? `${prompt.input}▏` : session.query || current.filter;
  const info = filter ? `/ ${filter}` : page.info;
  const lines = info ? [paint("page", fit(info, size))] : [];
  const visible = height - lines.length;
  const start = Math.max(0, Math.min(index - Math.floor(visible / 2), items.length - visible));
  for (const [i, row] of items.slice(start, start + visible).entries()) {
    const selected = !inMenu && i + start === index;
    const hasState = "action" in row || session.section === "Workshop" || session.section === "Settings";
    const meta = hasState
      ? fit(row.meta, Math.max(9, Math.floor(size * 0.56)))
      : size >= 31
        ? fit(row.meta, Math.min(18, Math.floor(size * 0.4)))
        : "";
    const filler = size - 2 - width(meta);
    const name = fit(row.title, filler - (meta ? 2 : 0));
    lines.push(highlighted(pad(name, filler) + (selected ? meta : paint("muted", meta)), selected, size));
  }
  if (!items.length) {
    const empty = filter ? "No matches." : page.title === "Today" ? "Nothing scheduled today." : `No ${title} yet.`;
    lines.push(paint("muted", fit(pending ? "Loading…" : session.message ? "" : empty, size)));
  }
  const count = items.length ? ` · ${inMenu ? "" : `${index + 1}/`}${items.length}${page.next ? "+" : ""}` : "";
  return panel(title + count, cols, rows, lines, tone);
}

function dialog(s: Session, cols: number, rows: number): string[] {
  const prompt = s.prompt;
  const size = cols - 4;
  if (!prompt || prompt.kind === "filter") return [];
  const show = (title: string, lines: string[], tail = false) => {
    const wrapped = lines.flatMap((line) => wrap(line, size));
    if ("scroll" in prompt) {
      prompt.scroll = Math.min(prompt.scroll, Math.max(0, wrapped.length - rows + 2));
      return panel(title, cols, rows, wrapped.slice(prompt.scroll), "menu");
    }
    return panel(title, cols, rows, tail ? wrapped.slice(-(rows - 2)) : wrapped, "menu");
  };
  switch (prompt.kind) {
    case "help":
      return show("keys", [
        "↑ ↓   j k     Move",
        "Enter   →     Open",
        "Esc   ←       Back",
        "Tab           Menu",
        "/             Search",
        "PgUp   PgDn   Scroll",
        "[   ]         Previous or next page",
        "t             Upcoming, past, all",
        "n             New note",
        "i             Available or installed apps",
        "x             Run or review a command",
        "Backspace     Clear a field or reset a default",
        "r             Refresh",
        "v             Split or single view",
        "q   Ctrl+C    Quit",
      ]);
    case "setting": {
      const wait = prompt.key === "readTimeoutMs";
      const hint = wait ? "Wait for city data in milliseconds (1–60000)" : prompt.key === "city" ? "City URL or DID" : "Host URL";
      return show(wait ? "Read Timeout" : prompt.key, [hint, "", `${prompt.input}▏`], true);
    }
    case "field":
      return show(
        prompt.field.name,
        [prompt.field.hint || prompt.field.type, "", `${prompt.field.masked ? "•".repeat(prompt.input.length) : prompt.input}▏`],
        true,
      );
    case "confirm": {
      const { form, label } = prompt;
      const lines = form.fields.filter((f) => f.value !== undefined).map((f) => `${f.name}  ${displayValue(f)}`);
      return show("review", [form.title, label || form.command.spec.doc, "", s.who || "Guest", s.cli.label, "", ...lines]);
    }
    case "logout":
      return show("account", ["Sign out on this device?", "", s.who]);
    case "login":
      return show("sign in", [
        `Open ${s.cli.host}/give on a signed-in device.`,
        "Paste this link and choose Allow.",
        "",
        prompt.link || "Getting link…",
        "",
        prompt.check ? `Check number  ${prompt.check}` : "Waiting for approval…",
      ]);
    case "signed":
      return show("signed in", [s.who, "", "Match this number on both devices.", prompt.check]);
    case "note":
      return show("new note", [`${prompt.input}▏`], true);
  }
}

function shortcuts(s: Session): string[] {
  if (s.pending && !s.loadingHome && s.prompt?.kind !== "login") return ["esc back", "ctrl+c quit"];
  switch (s.prompt?.kind) {
    case "help":
      return ["↑↓ scroll", "esc back"];
    case "filter":
      return ["enter search", "esc cancel"];
    case "note":
    case "field":
    case "setting":
      return ["enter save", "esc cancel"];
    case "confirm":
      return ["y confirm", "esc cancel", "↑↓ scroll"];
    case "login":
      return s.prompt.link && process.platform === "darwin"
        ? [s.prompt.copied ? "c copied" : "c copy link", "esc cancel", "↑↓ scroll"]
        : ["esc cancel", "↑↓ scroll"];
    case "logout":
      return ["y sign out", "esc cancel"];
    case "signed":
      return ["enter passport", "esc close"];
  }
  if (s.inMenu) return ["↑↓ move", "enter open", "r refresh", "? keys", "q quit", "v view"];
  const page = s.current.page;
  if (page.kind === "form")
    return ["enter edit", page.command.spec.effect === "write" ? "x review" : "x run", "↑↓ move", "esc back", "backspace clear"];
  if (page.kind === "detail") {
    const open =
      page.command &&
      (Object.keys(page.command.spec.args.fields ?? {}).length
        ? "enter options"
        : page.command.spec.effect === "write"
          ? "enter review"
          : "enter run");
    return [...(open ? [open] : []), "↑↓ scroll", "esc back", "? keys", "q quit"];
  }
  const result = ["↑↓ move", "enter open", "esc back"];
  if (s.section === "Notes") result.push("n new");
  if (s.section === "Events") result.push("t period");
  if (!s.history.length && s.section === "Workshop") result.push(s.installed ? "i available" : "i installed");
  if (!s.history.length && s.section === "Settings") {
    const selected = s.items[s.current.selection];
    if (selected && "action" in selected && selected.action.kind === "setting") {
      const { key } = selected.action;
      result[1] = key === "daemon" || key === "local" ? "enter toggle" : "enter edit";
      result.push("backspace reset");
    }
    result.push("r refresh");
  }
  if (s.cursors.length > 1) result.push("[ prev");
  if (page.next) result.push("] next");
  result.push("/ search", "? keys", "q quit");
  return result;
}

export function draw(s: Session, columns: number, rows: number): string[] {
  if (columns < 36 || rows < 10) return [fit("Resize to 36 × 10 · q quit", columns)];
  const cols = columns - 2;
  const height = rows - 4;
  const split = !s.full && cols >= 68;
  const inset = Math.min(30, Math.floor(cols * 0.31));
  const overlay = s.prompt && s.prompt.kind !== "filter";
  const account = fit(`~${s.who || "guest"}`, Math.min(22, Math.floor(cols / 3)));
  const page = fit(s.heading, Math.min(cols - width(account) - 9, Math.floor(cols / 3)));
  const badge = paint("badge", " pol ") + paint("page", ` • ${page}`);
  const site = fit(s.cli.label, cols - width(badge) - width(account) - 5);
  const header = pad(badge + (site ? `   ${paint("muted", site)}` : ""), cols - width(account)) + account;
  let body: string[];
  if (overlay) body = dialog(s, cols, height);
  else if (split) {
    const main = content(s, cols - inset - 1, height);
    body = menu(s, inset, height).map((line, i) => `${line} ${main[i]}`);
  } else body = s.inMenu ? menu(s, cols, height) : content(s, cols, height);
  const status = s.current.page.kind === "form" ? "" : s.current.page.status;
  const partial = "Sync incomplete · r refresh";
  const partialHint = `${partial} · Settings → Read Timeout`;
  const notice = s.message
    ? paint("error", fit(s.message, cols))
    : s.pending && s.prompt?.kind !== "login"
      ? paint("page", "Loading…")
      : status === "partial"
        ? paint("menu", width(partialHint) <= cols ? partialHint : fit(partial, cols))
        : status === "offline"
          ? paint("menu", "Offline · saved data")
          : s.cli.local
            ? paint("menu", "Local")
            : "";
  const mono = s.cli.device?.appearance.theme === "mono";
  return [header, ...body, notice, footer(shortcuts(s), cols), ""].map((line) => ` ${mono ? monochrome(line) : line}`);
}
