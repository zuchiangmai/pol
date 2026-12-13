import { LISTING_TYPE, type Listing, listingBody, parseListing } from "@pol/contract/market";
import { bodyCid, createGenesis, rotationKey, secretKeySigner, signRecord, verifyRecord } from "@pol/zu";

export const city = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const manifest = { name: "ledger", version: "1.0.0" };

export async function signListing(
  seed: number,
  version = manifest.version,
  grants: Listing["grants"] = { keys: { types: ["ledger/change"] } },
): Promise<Listing> {
  const signer = secretKeySigner(new Uint8Array(32).fill(seed));
  const rotation = rotationKey("p256", new Uint8Array(32).fill(seed + 1));
  const { did } = await createGenesis({ rotation, zuKeys: [signer.pub] });
  const body = listingBody({
    ...manifest,
    version,
    title: "Ledger",
    summary: "Keep track of a local amount.",
    code: `() => ({ apply() {}, commands: { source: { doc: "Read the source.", effect: "read", args: { type: "map" }, run() { return { ok: true, data: "factory" } } } } })`,
    grants,
    category: "Tools",
  });
  const header = await signRecord({ by: did, to: city, type: LISTING_TYPE, key: manifest.name, at: 1, body: bodyCid(body) }, signer);
  const verdict = await verifyRecord(header, { isKeyOf: (by, pub) => by === did && pub === signer.pub });
  if (!verdict.ok) throw new Error(verdict.detail);
  const listing = parseListing({ header, cid: verdict.cid, body });
  if (!listing) throw new Error("Invalid test listing");
  return listing;
}
