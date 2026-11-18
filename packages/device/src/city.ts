// A city's state as this device works it out (specs/city.md "Working Out the
// State"): its governance chain and invitations, read from its host and
// checked here, folded by the same rules the host uses.

import {
  type CityState,
  cityState,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
} from "@pol/zu";
import type { RecordClient } from "./records.ts";

export interface City {
  readonly did: string;
  readonly chain: readonly GovernanceRecord[];
  readonly state: CityState;
}

export async function readCity(store: RecordClient, did: string): Promise<City> {
  const [roles, invites] = await Promise.all([
    store.query({ to: did, type: ROLE_TYPE, all: true }),
    store.query({ to: did, type: INVITE_TYPE }),
  ]);
  const records: GovernanceRecord[] = roles.map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) }));
  const invitations: Invitation[] = [];
  for (const r of invites) {
    const hash = r.body && parseInviteBody(r.body);
    if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
  }
  const { chain } = orderChain(records);
  return { did, chain, state: cityState(did, chain, invitations) };
}
