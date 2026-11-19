// What 设置's 服务 section hands its view (ctx.slots.show("services.section", services)).
// The plugin is packages/app-services (zumind 0122, 0128): each service an app
// needs, and who provides it; each source on its own card, with the API keys
// it uses (a key belongs to the source that may use it, not to a list of its
// own). The view came with pol: packages/ui/src/views/services/.

/** Who provides a service: the city's host, something on this device, or an app. */
export type SourceKind = "city" | "local" | "app";

export interface ServiceSource {
  readonly id: string;
  readonly kind: SourceKind;
  readonly label: string;
}

export interface ServiceRow {
  /** The service's name, such as "ai". */
  readonly name: string;
  readonly sources: readonly ServiceSource[];
  /** The source the person chose; undefined when they left it to the default. */
  readonly chosen: string | undefined;
  /** The source that provides it now; undefined when nothing does. */
  readonly active: string | undefined;
}

/** A value a source uses, from the device's variable store. */
export interface SourceKey {
  readonly name: string;
  /** A secret is never read back; only whether it is set. */
  readonly secret: boolean;
  /** The value of one that is not secret, such as an address. */
  readonly value: string | undefined;
  readonly set: boolean;
  /** The hosts a secret may be sent to. */
  readonly hosts: readonly string[];
}

/** One source with the services it offers and the keys it may use. */
export interface SourceCard {
  readonly source: ServiceSource;
  readonly services: readonly string[];
  readonly keys: readonly SourceKey[];
}

export interface ServicesApi {
  list(): readonly ServiceRow[];
  /** Picks who provides a service; undefined goes back to the default (the city's). */
  choose(service: string, source: string | undefined): void;
  cards(): readonly SourceCard[];
  /** Keys no source may use yet: set before the source that uses them came. */
  loose(): readonly SourceKey[];
  /** Sets a key's value; a secret stays one. */
  setKey(name: string, value: string): void;
  /** Takes the variables of a .env file; how many it took. */
  importEnv(text: string): number;
  watch(changed: () => void): () => void;
}
