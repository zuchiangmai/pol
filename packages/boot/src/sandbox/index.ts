// @pol/boot/sandbox: where app plugins run (zumind 0132). Importing this entry
// does not lock the page down; the device page calls hardenPage() first.

export * from "./compartment.ts";
export * from "./facade.ts";
