// Where this page's DID directory and city are. In development the directory
// is the in-memory one of packages/devdir; the real one is https://plc.zuzalu.ink.

export const DIRECTORY: string = import.meta.env.VITE_DIRECTORY ?? "http://127.0.0.1:4101";

/** The host of this page's city: the page's own origin, whose /.well-known/ is the host's. */
export const HOST: string = location.origin;

/** The city records written here are meant for. */
export const CITY: string = import.meta.env.VITE_CITY ?? "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

/** A demonstration type, until record types are designed. */
export const NOTE_TYPE = "pol/note";

/** Plain HTTP and did:web:localhost are allowed in development. */
export const DEV: boolean = import.meta.env.DEV;
