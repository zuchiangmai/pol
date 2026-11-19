// Imported before "ses" wherever "ses" is imported: SES reads globalThis.Temporal
// when its module is evaluated, so this has to run first.
//
// Chrome 157 installs a native Temporal whose namespace, classes and prototypes
// belong to another realm (their Object and Function are not this page's).
// SES refuses it ("unexpected Temporal __proto__") and lockdown() throws, so the
// page never starts. Its objects could not be frozen as this realm's either. No
// pol code uses Temporal, so a Temporal not made from this realm's Object is
// removed; a well-formed one is left for SES to tame.

const temporal: unknown = (globalThis as { Temporal?: unknown }).Temporal;
if (typeof temporal === "object" && temporal !== null && Object.getPrototypeOf(temporal) !== Object.prototype) {
  delete (globalThis as { Temporal?: unknown }).Temporal;
}
