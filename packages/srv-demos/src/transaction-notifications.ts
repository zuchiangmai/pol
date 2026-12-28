interface Notification {
  message(): void;
  event(): void;
}

export class TransactionNotifications {
  readonly #pending: Notification[] = [];
  readonly #batches: Notification[][] = [];

  get cursor() {
    return this.#pending.length;
  }

  record(notification: Notification) {
    this.#pending.push(notification);
  }

  discard(cursor: number) {
    this.#pending.length = cursor;
  }

  committed() {
    if (!this.#pending.length) return;
    this.#batches.push(this.#pending.splice(0));
    if (this.#batches.length > 1) return;
    while (this.#batches.length) {
      const batch = this.#batches[0]!;
      for (const item of batch) item.message();
      for (const item of batch) item.event();
      this.#batches.shift();
    }
  }
}
