// Every way health talked to a server in V0.2, in one place. V0.2's health
// had its own backend (sibian-os src/lib/health/config.ts: a lab backend and
// its gateways), reached with fetch and with statements signed by os.detach.
// pol's host has none of these services yet: each function below throws a
// NoService that says which service it waits for, and the V0.2 screen that
// called it shows its own failure. Nothing here sends a health value
// anywhere; a function that would is not called until its service exists.
//
// What V0.2 sent, by call (sibian-os src/lib/health):
// - POST /h/1/key (store/keys.ts): the person's X25519 public key, so a desk
//   could seal results to it. In pol this is a health/key record instead
//   (the app's api, `publish`); no network call is left.
// - GET /h/1/inbox/<pk> (inbox.ts): sealed results waiting for that key. In
//   pol these are health/result records (`results`); no network call is left.
// - POST /h/1/self (self-flow.ts): a six-digit code for a desk's device, given
//   the device id and the public key.            -> labPost, waits for the lab service.
// - POST /h/1/seca, GET /h/1/seca/... (seca-self-flow.ts): a body-composition
//   scan at a seca device: the person's profile (birth, sex, height, weight,
//   ethnicity) is sent to register, then a ticket is polled for the sealed
//   result and a PDF address.                    -> labPost, labGet, wait for the lab service.
// - POST /h/1/whoop/token, GET /h/1/whoop/... (whoop/sync.ts): the WHOOP relay,
//   carrying the person's own WHOOP client id, secret and tokens.
//                                                -> whoop, waits for a WHOOP relay on the host.
// - GET /h/1/models/<sha256> (ocr/models.ts): the lab-report reader's model
//   files (public, checked by hash).            -> modelBase, waits for model files on the host.

/** A service health used in V0.2 that pol's host may not offer. */
export type Service = "lab" | "whoop" | "models";

/** A service health used in V0.2 that pol's host does not offer yet. */
export class NoService extends Error {
  override name = "NoService";
  constructor(readonly service: Service) {
    super(
      service === "lab"
        ? "the city's lab service (self-service codes, seca scans) is not on pol's host yet"
        : service === "whoop"
          ? "the WHOOP relay is not on pol's host yet"
          : "the lab-report reader's model files are not served by pol's host yet",
    );
  }
}

/** A signed request to the lab service (V0.2: keys.post to /h/1/self, /h/1/seca). */
export function labPost(_path: string, _type: string, _body: Record<string, unknown>): Promise<never> {
  return Promise.reject(new NoService("lab"));
}

/** A plain read from the lab service (V0.2: GET /h/1/seca/...). */
export function labGet(_path: string): Promise<never> {
  return Promise.reject(new NoService("lab"));
}

/** The WHOOP relay (V0.2: /h/1/whoop/token and /h/1/whoop/<path>). */
export function whoop(_path: string, _init?: RequestInit): Promise<never> {
  return Promise.reject(new NoService("whoop"));
}

/**
 * Where the reader's model files come from. Empty: nowhere yet, which V0.2's
 * screens already treat as "not configured" (ocr-flow.ts) and so never fetch.
 */
export function modelBase(): string {
  return "";
}

/**
 * Whether pol's host offers a service, read from the functions above: the
 * model files when modelBase names where they are; the lab service and the
 * WHOOP relay never, since labPost, labGet and whoop refuse every call. The
 * screens hide what needs a service that is not offered.
 */
export function offers(service: Service): boolean {
  return service === "models" ? modelBase() !== "" : false;
}

/**
 * V0.2's Net (proto/request.ts) for the code that still takes one: every
 * call goes to the function above for its path, and so is refused. `base`
 * is empty; `aud` was the backend's host and there is none.
 */
export const net = {
  base: "",
  aud: "",
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const path = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    if (path.startsWith("/h/1/whoop/")) return whoop(path, init);
    if (path.startsWith("/h/1/models/")) return Promise.reject(new NoService("models"));
    return init?.method === "POST" ? labPost(path, "", {}) : labGet(path);
  },
};
