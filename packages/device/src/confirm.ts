import { ConfigIssue, type Field, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { domain } from "@pol/locale/words";
import { type Context, Service } from "cordis";
import type { Confirmer, ConfirmRequest } from "./keys.ts";
import { VERSION } from "./version.ts";

const tShell = domain("pol-shell");

export type HeadlessConfirmPolicy = "prompt" | "deny" | "approve";

export interface ConfirmConfig {
  readonly policy: Volatile<HeadlessConfirmPolicy>;
}

export interface ConfirmTtyInput {
  readonly isTTY?: boolean | undefined;
  resume?(): void;
  pause?(): void;
  on(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  removeListener(event: "data", listener: (chunk: Uint8Array | string) => void): unknown;
  removeListener(event: "end" | "close", listener: () => void): unknown;
}

export interface ConfirmTtyOutput {
  readonly isTTY?: boolean | undefined;
  write(chunk: string): unknown;
}

export interface ConfirmTtyStreams {
  readonly stdin: ConfirmTtyInput;
  readonly stderr: ConfirmTtyOutput;
}

export type ConfirmHandler = (request: ConfirmRequest) => Promise<boolean> | boolean;

declare module "cordis" {
  interface Context {
    confirm: ConfirmService;
  }
  interface Events {
    "confirm/ask"(request: ConfirmRequest): Promise<boolean> | boolean | undefined;
  }
}

const confirmPolicyField: Field<HeadlessConfirmPolicy> = (value) => {
  const v = value ?? "prompt";
  if (v === "prompt" || v === "deny" || v === "approve") return v;
  throw new ConfigIssue("policy must be prompt, deny, or approve");
};

function defaultProcessStreams(): ConfirmTtyStreams | undefined {
  const proc = (globalThis as { readonly process?: { readonly stdin?: ConfirmTtyInput; readonly stderr?: ConfirmTtyOutput } }).process;
  if (!proc?.stdin || !proc?.stderr) return undefined;
  return { stdin: proc.stdin, stderr: proc.stderr };
}

function formatHeadlessPrompt(request: ConfirmRequest): string {
  const { prompt } = request;
  if (prompt) {
    const lines = [`${prompt.title} (${request.plugin} · ${request.record.type})`];
    for (const [label, value] of prompt.rows) {
      lines.push(`  ${label}: ${value}`);
    }
    lines.push(`${prompt.yes} [y/N]: `);
    return lines.join("\n");
  }
  const sentence = tShell("“{plugin}” wants to sign a {type} record as you.", {
    plugin: request.plugin,
    type: request.record.type,
  });
  return `${sentence} [y/N]: `;
}

function readTtyLine(stdin: ConfirmTtyInput, registerAbort: (abort: () => void) => () => void): Promise<string> {
  return new Promise((resolve) => {
    const decoder = new TextDecoder();
    let buffer = "";
    let settled = false;
    let unregister = (): void => {};
    const cleanup = (): void => {
      unregister();
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      stdin.removeListener("close", onEnd);
      stdin.pause?.();
    };
    const finish = (line: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(line);
    };
    const onData = (chunk: Uint8Array | string): void => {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      const nl = buffer.indexOf("\n");
      if (nl >= 0) finish(buffer.slice(0, nl).replace(/\r$/, ""));
    };
    const onEnd = (): void => {
      buffer += decoder.decode();
      finish(buffer.replace(/\r$/, ""));
    };
    unregister = registerAbort(() => finish(""));
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.on("close", onEnd);
    stdin.resume?.();
  });
}

export class ConfirmService extends Service implements Confirmer {
  static readonly about = { title: "Confirmation", summary: "Ask for confirmation before signing", version: VERSION };

  static readonly Config = fields<ConfirmConfig>({
    policy: field.volatile(confirmPolicyField),
  });

  private readonly home: Context;
  private readonly config: LiveFields<ConfirmConfig>;
  private readonly m = {
    handler: undefined as ConfirmHandler | undefined,
    streams: undefined as ConfirmTtyStreams | undefined,
    promptQueue: Promise.resolve(),
    activeAborts: new Set<() => void>(),
    disposed: false,
  };

  constructor(ctx: Context, config: Partial<LiveFields<ConfirmConfig>> = {}) {
    super(ctx, "confirm");
    this.home = ctx;
    this.config = { policy: config.policy ?? "prompt" };
    ctx.effect(
      () => () => {
        this.m.disposed = true;
        for (const abort of [...this.m.activeAborts]) abort();
        this.m.activeAborts.clear();
      },
      "confirm.lifecycle",
    );
  }

  setHandler(handler: ConfirmHandler | undefined): () => void {
    this.m.handler = handler;
    return () => {
      if (this.m.handler === handler) this.m.handler = undefined;
    };
  }

  setStreams(streams: ConfirmTtyStreams | undefined): () => void {
    this.m.streams = streams;
    return () => {
      if (this.m.streams === streams) this.m.streams = undefined;
    };
  }

  confirm(request: ConfirmRequest): Promise<boolean> {
    if (this.m.handler) {
      return Promise.resolve(this.m.handler(request));
    }
    const hooked = this.home.bail("confirm/ask", request);
    if (hooked !== undefined) {
      return Promise.resolve(hooked);
    }
    const doc = globalThis.document;
    if (!doc) {
      return this.confirmHeadless(request);
    }
    return new Promise((resolve) => {
      const dialog = doc.createElement("dialog");
      dialog.className = "pol-confirm";
      const { prompt } = request;
      const yes = doc.createElement("button");
      yes.className = "btn accent";
      yes.textContent = prompt?.yes ?? tShell("Sign");
      const no = doc.createElement("button");
      no.className = "btn ghost";
      no.textContent = prompt ? tShell("Cancel") : tShell("Don’t Sign");
      const finish = (answer: boolean): void => {
        dialog.close();
        dialog.remove();
        resolve(answer);
      };
      yes.addEventListener("click", () => finish(true));
      no.addEventListener("click", () => finish(false));
      dialog.addEventListener("cancel", () => finish(false));
      const foot = doc.createElement("div");
      foot.className = "foot";
      foot.append(no, yes);
      if (prompt) {
        const head = doc.createElement("h4");
        head.textContent = prompt.title;
        const list = doc.createElement("dl");
        for (const [label, value] of prompt.rows) {
          const dt = doc.createElement("dt");
          dt.textContent = label;
          const dd = doc.createElement("dd");
          dd.textContent = value;
          list.append(dt, dd);
        }
        const who = doc.createElement("small");
        who.textContent = `${request.plugin} · ${request.record.type}`;
        dialog.append(head, list, who, foot);
      } else {
        const text = doc.createElement("p");
        text.textContent = tShell("“{plugin}” wants to sign a {type} record as you.", {
          plugin: request.plugin,
          type: request.record.type,
        });
        dialog.append(text, foot);
      }
      doc.body.append(dialog);
      dialog.showModal();
    });
  }

  private confirmHeadless(request: ConfirmRequest): Promise<boolean> {
    if (this.m.disposed) return Promise.resolve(false);
    const policy = readLive(this.config.policy);
    if (policy === "approve") return Promise.resolve(true);
    if (policy === "deny") return Promise.resolve(false);
    const streams = this.m.streams ?? defaultProcessStreams();
    if (!streams || streams.stdin.isTTY !== true || streams.stderr.isTTY !== true) {
      return Promise.resolve(false);
    }
    const run = this.m.promptQueue.then(async () => {
      if (this.m.disposed) return false;
      streams.stderr.write(formatHeadlessPrompt(request));
      const answer = await readTtyLine(streams.stdin, (abort) => {
        this.m.activeAborts.add(abort);
        return () => this.m.activeAborts.delete(abort);
      });
      return /^(?:y|yes)$/i.test(answer.trim());
    });
    this.m.promptQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
