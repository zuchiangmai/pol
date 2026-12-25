import type { EntryId } from "@earendil-works/pi-durable";
import {
  type PiClientMessage,
  PiCommandOutbox,
  type PiOutboxSubmit,
  type PiServerMessage,
  PiSessionMirror,
  type PiSessionView,
} from "pi-session-view";

export type { PiMessage, PiRunningTool, PiSessionView } from "pi-session-view";
export { isWorkReport, stripSenderEnvelope } from "./senders.ts";

const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 15_000;

type PiResult = Extract<PiServerMessage, { type: "result" }>["result"];

export interface LiveThreadOptions {
  /** Where the server's HTTP handler is mounted, without a trailing slash. */
  readonly baseUrl: string;
  readonly threadId: string;
  /** Headers that say who asks, made anew for every request. */
  readonly headers: (url: string) => Promise<Record<string, string>> | Record<string, string>;
  readonly onChange: (view: PiSessionView) => void;
  readonly onOnline?: (online: boolean) => void;
  readonly fetch?: typeof fetch;
}

type Settle = { readonly resolve: () => void; readonly reject: (error: Error) => void };

/**
 * One thread, kept current over HTTP. After a dropped connection it connects again, gets only what it missed, and
 * sends every unanswered message again; the server runs each message once.
 */
export class LiveThread {
  readonly #options: LiveThreadOptions;
  readonly #fetch: typeof fetch;
  readonly #mirror: PiSessionMirror;
  readonly #outbox = new PiCommandOutbox();
  readonly #sent = new Map<string, Settle>();
  readonly #closing = new AbortController();
  #connection: AbortController | undefined;
  #wakeRetry: (() => void) | undefined;
  #sendFailed = false;

  constructor(options: LiveThreadOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#mirror = new PiSessionMirror(options.onChange);
    void this.#run();
  }

  get view(): PiSessionView {
    return this.#mirror.view;
  }

  /** Resolves once the server has the message, however many connections that takes; rejects when the server refuses it. */
  send(text: string): Promise<void> {
    if (this.#closing.signal.aborted) return Promise.reject(new Error("The thread is closed."));
    const command = this.#outbox.submit(text);
    const taken = new Promise<void>((resolve, reject) => this.#sent.set(command.id, { resolve, reject }));
    void this.#submit(command);
    return taken;
  }

  loadEarlier(): Promise<void> {
    return this.#mirror.loadEarlier();
  }

  fillGap(gap: { after: EntryId; upTo: EntryId }): Promise<void> {
    return this.#mirror.fillGap(gap);
  }

  /** Connects again now, for example when the device is back online. */
  retryNow(): void {
    this.#wakeRetry?.();
  }

  close(): void {
    this.#closing.abort();
    this.#connection?.abort();
    this.#wakeRetry?.();
    this.#mirror.close();
    this.#outbox.clear();
    for (const { reject } of this.#sent.values()) reject(new Error("The thread is closed."));
    this.#sent.clear();
  }

  async #run(): Promise<void> {
    let retryMs = FIRST_RETRY_MS;
    while (!this.#closing.signal.aborted) {
      const connection = new AbortController();
      this.#connection = connection;
      const connected = await this.#follow(connection.signal).catch(() => false);
      connection.abort();
      this.#mirror.close();
      if (this.#closing.signal.aborted) return;
      this.#options.onOnline?.(false);
      if (connected && !this.#sendFailed) retryMs = FIRST_RETRY_MS;
      await this.#pause(retryMs);
      retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
    }
  }

  async #follow(signal: AbortSignal): Promise<boolean> {
    let from: EntryId | undefined;
    this.#mirror.open((message) => {
      if (message.type === "watch") from = message.from;
      else void this.#request(message);
    });
    const url = `${this.#options.baseUrl}/threads/${encodeURIComponent(this.#options.threadId)}/live`;
    const response = await this.#fetch(from === undefined ? url : `${url}?from=${from}`, {
      headers: await this.#options.headers(url),
      signal,
    });
    if (!response.ok || !response.body) throw new Error(`The server answered ${response.status}.`);
    this.#options.onOnline?.(true);
    this.#outbox.sendPending((data) => void this.#submit(JSON.parse(data) as PiOutboxSubmit));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    for (;;) {
      const chunk = await reader.read().catch(() => undefined);
      if (!chunk || chunk.done) return true;
      const frames = (rest + decoder.decode(chunk.value, { stream: true })).split("\n\n");
      rest = frames.pop() ?? "";
      for (const frame of frames) {
        if (frame.startsWith("data: ")) this.#mirror.receive(JSON.parse(frame.slice("data: ".length)) as PiServerMessage);
      }
    }
  }

  async #request(message: PiClientMessage): Promise<void> {
    if (message.type !== "entries") return;
    const answer = await this.#post("entries", { query: message.query, limit: message.limit }, message.id);
    this.#mirror.receive(answer ?? { type: "error", id: message.id, message: "Disconnected" });
  }

  async #submit(command: PiOutboxSubmit): Promise<void> {
    const answer = await this.#post("send", { text: command.input, requestId: command.operationId }, command.id);
    this.#sendFailed = answer === undefined;
    if (!answer) {
      this.#connection?.abort();
      return;
    }
    this.#outbox.receive(answer);
    const settle = this.#sent.get(command.id);
    this.#sent.delete(command.id);
    if (answer.type === "error") settle?.reject(new Error(answer.message));
    else settle?.resolve();
  }

  async #post(action: string, body: object, id: string): Promise<Extract<PiServerMessage, { type: "result" | "error" }> | undefined> {
    const url = `${this.#options.baseUrl}/threads/${action}`;
    try {
      const response = await this.#fetch(url, {
        method: "POST",
        headers: { ...(await this.#options.headers(url)), "content-type": "application/json" },
        body: JSON.stringify({ threadId: this.#options.threadId, ...body }),
        signal: this.#closing.signal,
      });
      if (response.status >= 500 || response.status === 429) return undefined;
      const result = (await response.json()) as PiResult & { error?: unknown };
      if (response.ok) return { type: "result", id, result };
      return { type: "error", id, message: typeof result.error === "string" ? result.error : `The server answered ${response.status}.` };
    } catch {
      return undefined;
    }
  }

  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#wakeRetry = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.#wakeRetry = done;
    });
  }
}
