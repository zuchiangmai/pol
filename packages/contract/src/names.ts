// What a person is called when no name is known (packages/device names.ts; zumind 0156).

/** How a person is shown when no name is known: the last six characters of their DID. */
export const shortName = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);
