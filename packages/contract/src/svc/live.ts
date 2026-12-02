import { service } from "@pol/zu";

/** Blind-signature anonymous Live service: issues one POPRF pass per resident per event and relays verified anonymous thoughts and likes. */
export const description = service({
  $type: "svc",
  v: 1,
  name: "live",
  doc: "Blind-signature anonymous Live room pass issuer and city relay",
  calls: {
    key: {
      doc: "Return the city's 32-byte Ristretto255 POPRF public key",
      anon: true,
      ret: {
        type: "map",
        req: ["pk"],
        fields: {
          pk: { type: "bytes", doc: "32-byte Ristretto255 POPRF public key" },
        },
      },
    },
    issue: {
      doc: "Issue one blind POPRF evaluation per resident per live event; server never sees the alias public key",
      args: {
        type: "map",
        req: ["event", "blinded"],
        fields: {
          event: { type: "string", doc: "Event ref (<host>~<key>)" },
          blinded: { type: "bytes", doc: "32-byte blinded Ristretto255 group element" },
        },
      },
      ret: {
        type: "map",
        req: ["evaluated", "proof", "pk"],
        fields: {
          evaluated: { type: "bytes", doc: "32-byte evaluated Ristretto255 group element" },
          proof: { type: "bytes", doc: "64-byte RFC 9497 DLEQ proof" },
          pk: { type: "bytes", doc: "32-byte Ristretto255 POPRF public key" },
        },
      },
      errs: {
        already: "this resident already claimed an anonymous pass for this event",
        off: "live room is not enabled for this event",
        closed: "the city is closed",
      },
    },
    say: {
      doc: "Publish an anonymous thought backed by a blind pass without caller authentication",
      anon: true,
      args: {
        type: "map",
        req: ["event", "key", "text", "pub", "token", "sig"],
        fields: {
          event: { type: "string", doc: "Event ref (<host>~<key>)" },
          key: { type: "string", doc: "Fresh record key for this live/say record" },
          text: { type: "string", doc: "Thought text (up to 280 characters)" },
          re: { type: "string", doc: "Ref of the thought in the same room this one answers (<author>~<key>)" },
          pub: { type: "bytes", doc: "32-byte per-event Ed25519 alias public key" },
          token: { type: "bytes", doc: "64-byte finalized POPRF token for (event, pub)" },
          sig: { type: "bytes", doc: "64-byte Ed25519 signature over the canonical say action" },
        },
      },
      ret: {
        type: "map",
        req: ["ref", "key"],
        fields: {
          ref: { type: "string", doc: "Published record ref (<city>~<key>)" },
          key: { type: "string", doc: "Published record key" },
        },
      },
      errs: {
        off: "live room is not enabled for this event",
        closed: "the city is closed",
      },
    },
    like: {
      doc: "Like or unlike a thought backed by a blind pass without caller authentication",
      anon: true,
      args: {
        type: "map",
        req: ["event", "thought", "on", "at", "pub", "token", "sig"],
        fields: {
          event: { type: "string", doc: "Event ref (<host>~<key>)" },
          thought: { type: "string", doc: "Thought ref (<author>~<key>)" },
          on: { type: "boolean", doc: "True to like, false to remove like" },
          at: { type: "integer", doc: "Monotonic client timestamp/sequence in ms" },
          pub: { type: "bytes", doc: "32-byte per-event Ed25519 alias public key" },
          token: { type: "bytes", doc: "64-byte finalized POPRF token for (event, pub)" },
          sig: { type: "bytes", doc: "64-byte Ed25519 signature over the canonical like action" },
        },
      },
      ret: {
        type: "map",
        req: ["ok"],
        fields: {
          ok: { type: "boolean" },
        },
      },
      errs: {
        off: "live room is not enabled for this event",
        closed: "the city is closed",
        stale: "like update is older than the latest accepted state",
      },
    },
  },
});
