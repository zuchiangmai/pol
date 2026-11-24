// Why a request to the city's host did not succeed, as an app reads it (packages/device link.ts and services.ts make
// the errors): what happens next.

export type NextStep = "wait" | "again" | "you" | "no" | "bug";
