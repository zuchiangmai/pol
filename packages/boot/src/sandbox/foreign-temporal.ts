const temporal: unknown = (globalThis as { Temporal?: unknown }).Temporal;
if (typeof temporal === "object" && temporal !== null && Object.getPrototypeOf(temporal) !== Object.prototype) {
  delete (globalThis as { Temporal?: unknown }).Temporal;
}
