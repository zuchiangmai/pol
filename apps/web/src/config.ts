// Where this page's DID directory, city index and city are. In development the
// directory is the in-memory one of packages/devdir; the real one is
// https://plc.zuzalu.ink.

export const DIRECTORY: string = import.meta.env.VITE_DIRECTORY ?? "http://127.0.0.1:4101";

/**
 * The city index, which lists every public city and finds one by its name (zumind 0153): VITE_CITY_INDEX when the
 * build sets it, else beside the directory the build names (https://plc.zuzalu.ink/cities), else the development one.
 */
export const CITY_INDEX: string = ((): string => {
  const index: string | undefined = import.meta.env.VITE_CITY_INDEX;
  if (index) return index;
  const directory: string | undefined = import.meta.env.VITE_DIRECTORY;
  // In development the directory is on :4101, the page on :4102 and the index on :4103.
  return directory ? `${directory.replace(/\/+$/, "")}/cities` : "http://127.0.0.1:4103/cities";
})();

/** The host of this page's city: the page's own origin, whose /.well-known/ is the host's. */
export const HOST: string = location.origin;

/**
 * The city the build names, for a page whose host has never answered pol-city on this device (@pol/ui-city start.ts):
 * VITE_CITY, else in development the test vectors' city. A built page names none unless VITE_CITY is set.
 */
export const CITY: string | undefined = import.meta.env.VITE_CITY ?? (import.meta.env.DEV ? "did:zu:q4cm5j2xk7hvn3oaz6t2wplb" : undefined);

/** Plain HTTP and did:web:localhost are allowed in development. */
export const DEV: boolean = import.meta.env.DEV;
