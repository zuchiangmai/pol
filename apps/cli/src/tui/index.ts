import { spawnSync } from "node:child_process";
import { emitKeypressEvents, type Key } from "node:readline";
import { parseArgs } from "node:util";
import { client } from "./client.ts";
import { draw } from "./render.ts";
import { Session } from "./session.ts";
import { TerminalTree } from "./tree.ts";

const usage = `Usage: pol tui [--city <did-or-url>] [--dir <path>] [--local | --no-local] [--read-timeout-ms <ms>]

Browse your city, switch accounts, manage defaults, and run plugin commands.
Use ↑ ↓ to move, Enter to open, Esc to go back, ? for keys, and q to quit.`;

export async function runTui(args: string[]): Promise<number> {
  const { stdin, stdout, stderr } = process;
  let session: Session;
  const tree = new TerminalTree();
  let done = false;
  let last: string[] = [];
  function redraw() {
    if (done) return;
    const frame = draw(session, stdout.columns, stdout.rows);
    let diff = "";
    for (const [i, line] of frame.entries()) {
      if (last[i] !== line) diff += `\x1b[${i + 1};1H\x1b[2K${line}`;
    }
    last = frame;
    if (diff) stdout.write(diff);
  }
  try {
    const { values } = parseArgs({
      args,
      allowNegative: true,
      options: {
        help: { type: "boolean", short: "h" },
        dir: { type: "string" },
        city: { type: "string" },
        local: { type: "boolean" },
        "read-timeout-ms": { type: "string" },
      },
    });
    if (values.help) {
      stdout.write(`${usage}\n`);
      return 0;
    }
    if (!stdin.isTTY || !stdout.isTTY || process.env.TERM === "dumb") {
      stderr.write("pol tui needs an interactive terminal. Run pol --list for text output.\n");
      return 2;
    }
    session = new Session(client({ ...values, readTimeoutMs: values["read-timeout-ms"] }, tree), redraw);
  } catch (error) {
    stderr.write(`pol tui: ${error instanceof Error ? error.message : "Check your options."}\n${usage}\n`);
    return 2;
  }
  return new Promise<number>((resolve) => {
    let paste: string | undefined;
    let unwatch: (() => void) | undefined;
    const wasRaw = stdin.isRaw;
    const resize = () => {
      last = [];
      stdout.write("\x1b[2J");
      redraw();
    };
    const stop = () => {
      if (done) return;
      done = true;
      unwatch?.();
      session.cancel();
      stdin.off("keypress", keypress);
      stdout.off("resize", resize);
      stdin.off("end", stop);
      process.off("SIGINT", stop);
      process.off("SIGHUP", stop);
      process.off("SIGTERM", stop);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stdout.write("\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l");
      resolve(0);
    };
    const keypress = (str: string | undefined, key: Key) => {
      const name = key.name ?? "";
      if (name === "paste-start") {
        paste = "";
        return;
      }
      if (paste !== undefined) {
        if (name !== "paste-end") {
          if (str && paste.length < 20000) paste += str;
          return;
        }
        const input = paste.replace(/\p{Cc}+/gu, " ");
        paste = undefined;
        if (session.prompt && "input" in session.prompt) void session.key("", input).then(redraw);
        return;
      }
      if ((key.ctrl && (name === "c" || name === "d")) || (str === "q" && !session.prompt)) return stop();
      if ((key.meta && name !== "escape") || key.ctrl) return;
      if (str === "c" && session.prompt?.kind === "login" && session.prompt.link && process.platform === "darwin") {
        const result = spawnSync("/usr/bin/pbcopy", [], { input: session.prompt.link, timeout: 1500 });
        session.prompt.copied = result.status === 0;
        session.message = session.prompt.copied ? "" : "Couldn’t copy the link.";
        redraw();
        return;
      }
      const typed = str && !/\p{Cc}/u.test(str) ? str : "";
      void session.key(typed || name, typed, Math.max(1, stdout.rows - 8)).then(redraw, stop);
    };
    stdin.setRawMode(true);
    emitKeypressEvents(stdin);
    stdin.on("keypress", keypress);
    stdin.on("end", stop);
    stdout.on("resize", resize);
    process.on("SIGINT", stop);
    process.on("SIGHUP", stop);
    process.on("SIGTERM", stop);
    stdin.resume();
    stdout.write("\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[2J");
    void session.start().then(() => {
      if (!done) unwatch = session.observe();
    }, stop);
  }).finally(() => tree.dispose());
}
