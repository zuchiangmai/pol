// The city as the device works it out (packages/device city.ts; specs/city.md): what an app may know of where it
// runs, and how it asks for the city again.

import type { OfficeTerm, Role } from "@pol/zu";

export interface RefreshOptions {
  /**
   * Bring the chain in line with the host now, however lately that was done: for a caller that is about to act on
   * what the host holds (who holds an office now), not for one that draws.
   */
  readonly force?: boolean;
}

/** What an app may know of where it runs: the city, the person, and who holds which office. Plain data. */
export interface CityView {
  readonly did: string;
  readonly label: string;
  /** The person on this device; undefined while no identity is unlocked. */
  readonly me: string | undefined;
  readonly resident: boolean;
  /** The offices the person holds in this city. */
  readonly roles: readonly Role[];
  readonly residents: readonly string[];
  readonly holders: Readonly<Record<Role, readonly string[]>>;
  /**
   * Who held which office when (officeTerms; heldAt reads it), to judge a record by the offices of the time it was
   * signed. ctx.city always gives it (empty until the chain has been read); a view made by hand without the chain
   * leaves it out, and then only `holders`, the offices now, is known.
   */
  readonly terms?: readonly OfficeTerm[];
  /** False until the city's chain has been read once. */
  readonly loaded: boolean;
}
