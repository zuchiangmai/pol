export const DIRECTORY: string = import.meta.env.VITE_DIRECTORY ?? "http://127.0.0.1:4101";

export const CITY_INDEX: string = ((): string => {
  const index: string | undefined = import.meta.env.VITE_CITY_INDEX;
  if (index) return index;
  const directory: string | undefined = import.meta.env.VITE_DIRECTORY;
  return directory ? `${directory.replace(/\/+$/, "")}/cities` : "http://127.0.0.1:4103/cities";
})();

export const HOST: string = location.origin;

export const CITY: string | undefined = import.meta.env.VITE_CITY ?? (import.meta.env.DEV ? "did:zu:q4cm5j2xk7hvn3oaz6t2wplb" : undefined);

export const DEV: boolean = import.meta.env.DEV;
