// The operated city's DID document in the did:zu directory, kept as the
// operator's config says (zumind 0117, 0157): the service named `pol` of type
// `city` gives the address of the city's host, and `zu://<handle>` in
// alsoKnownAs gives the city's handle, which a page confirms both ways
// (specs/map.md). The genesis carries both (plugins/cities.ts); after that the
// host reads the city's latest operation on every start and, when it says
// otherwise than the config, signs one update with the city's rotation key, so
// a city that moves to another host or domain is found there.
//
// Only what the config gives is compared: without an endpoint the `pol` entry
// is left as the directory has it, and without a handle the zu:// handles are.

import {
  type AuditEntry,
  checkLog,
  normalizeOperation,
  type PlcOperation,
  type RotationKey,
  submitOperation,
  updateOperation,
} from "@pol/zu";

/** What the operator's config says the city's DID document holds. */
export interface CityDocumentWish {
  /** The origin of the city's host, for the `pol` entry. */
  readonly endpoint: string | undefined;
  /** The city's handle, lowercase, for `zu://<handle>`. */
  readonly handle: string | undefined;
}

/** What an update changes. */
export type DocumentChanges = Partial<Pick<PlcOperation, "alsoKnownAs" | "services">>;

/** How long one request to the directory may take. */
const DIRECTORY_TIMEOUT_MS = 10_000;

/** The directory could not answer now (unreachable, too slow, 5xx, or not JSON): worth asking again later. */
export class DirectoryBusy extends Error {
  override name = "DirectoryBusy";
}

/** The directory's answer stands: no use asking again until the config or the directory changes. */
export class DocumentRefused extends Error {
  override name = "DocumentRefused";
}

/** What an update must change so that `op` says what the config says; undefined when it already does. */
export function documentChanges(op: PlcOperation, wish: CityDocumentWish): DocumentChanges | undefined {
  const changes: DocumentChanges = {};
  const pol = op.services.pol;
  if (wish.endpoint !== undefined && (pol?.type !== "city" || pol.endpoint !== wish.endpoint))
    changes.services = { ...op.services, pol: { type: "city", endpoint: wish.endpoint } };
  if (wish.handle !== undefined) {
    const want = `zu://${wish.handle}`;
    const zu = op.alsoKnownAs.filter((aka) => aka.startsWith("zu://"));
    // The config's handle is the city's only zu:// handle; other names (at:// and the like) stay, after it.
    if (zu.length !== 1 || zu[0] !== want) changes.alsoKnownAs = [want, ...op.alsoKnownAs.filter((aka) => !aka.startsWith("zu://"))];
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

/** fetch with the directory's time limit, ended early when `stop` is aborted. */
function limited(stop: AbortSignal, seen?: { status: number }): typeof fetch {
  return async (input, init) => {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(DIRECTORY_TIMEOUT_MS)]);
    let res: Response;
    try {
      res = await fetch(input, { ...init, signal });
    } catch (err) {
      throw new DirectoryBusy(err instanceof Error ? err.message : String(err));
    }
    if (seen) seen.status = res.status;
    return res;
  };
}

/** The city's latest valid operation, from its audit log, whose signatures and links are checked first (checkLog). */
export async function latestOperation(directory: string, did: string, stop: AbortSignal): Promise<PlcOperation> {
  const url = `${directory.replace(/\/$/, "")}/${did}/log/audit`;
  const res = await limited(stop)(url, { headers: { accept: "application/json" }, redirect: "error" });
  if (res.status >= 500) throw new DirectoryBusy(`${res.status} from ${url}`);
  if (!res.ok) throw new DocumentRefused(`${res.status} from ${url}: ${(await res.text()).trim()}`);
  let log: unknown;
  try {
    log = await res.json();
  } catch {
    throw new DirectoryBusy(`${url} did not answer JSON`);
  }
  if (!Array.isArray(log)) throw new DirectoryBusy(`${url} did not answer a list`);
  const check = checkLog(did, log as AuditEntry[]);
  if (!check.ok) throw new DocumentRefused(`the directory's log of ${did} does not check: ${check.why}`);
  const latest = (log as AuditEntry[]).filter((e) => e.did === did && !e.nullified).at(-1);
  const op = latest && normalizeOperation(latest.operation as PlcOperation);
  if (op?.type !== "plc_operation") throw new DocumentRefused(`${did} is deactivated`);
  return op;
}

/**
 * Brings the city's DID document in line with the config: reads the latest
 * operation and, when it differs, signs one update with `rotation` and sends
 * it. Answers the update sent, or undefined when the document already said so.
 * Throws DirectoryBusy when the directory could not answer now, and
 * DocumentRefused when its answer stands.
 */
export async function alignCityDocument(o: {
  directory: string;
  did: string;
  rotation: RotationKey;
  wish: CityDocumentWish;
  stop: AbortSignal;
}): Promise<{ op: PlcOperation; changes: DocumentChanges } | undefined> {
  const latest = await latestOperation(o.directory, o.did, o.stop);
  const changes = documentChanges(latest, o.wish);
  if (!changes) return undefined;
  if (!latest.rotationKeys.includes(o.rotation.didKey))
    throw new DocumentRefused("the key file's rotation key is not one of the city's rotation keys any more");
  const op = await updateOperation(latest, changes, o.rotation);
  const seen = { status: 0 };
  try {
    await submitOperation(o.directory, o.did, op, limited(o.stop, seen));
  } catch (err) {
    if (err instanceof DirectoryBusy) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw seen.status >= 500 ? new DirectoryBusy(message) : new DocumentRefused(message);
  }
  return { op, changes };
}
