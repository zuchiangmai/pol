// What 友人 hands to its view (ctx.views.show("friends", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/friends/view.jsx); this is
// what it reads and does, in the shape V0.2's app handed its view. Readers
// answer at once, from what the app has already read; `watch` says when the
// answers changed. What the page alone can do (drawing a code, the camera,
// sheets) is the view's side and is not here.
//
// A half is a link/know record its signer writes to the city, its key the
// other person's DID: "I know this person". Two halves, one each way, make two
// people friends. Each half counts only as its signer's.
//
// The meeting code is what one person shows and the other scans. It is not
// signed: it names a DID, the city it was shown in, and, as a receipt, the
// CID of the half its owner already signed for the scanner. The scanner's app
// signs only the scanner's own half; the other half counts once the record
// itself is held here, its signature checked by the kernel when it arrived.

/** One person around me, as the view lists them. */
export interface FriendPerson {
  /** Their DID. */
  readonly id: string;
  /** I signed my half. */
  readonly mine: boolean;
  /** They signed theirs. */
  readonly theirs: boolean;
  /** When the earlier of the two halves now standing was first signed, in milliseconds. */
  readonly since: number;
  /** Where we met, as my half says it; "" when it says nothing. */
  readonly where: string;
  /** The event we met at; pol's halves do not name one yet, so "". */
  readonly ev: string;
  /** The CID of my half, "" when there is none. */
  readonly half: string;
  /** The CID of their half, "" when there is none. */
  readonly theirHalf: string;
  /** My half is written on this device and the city's host has not kept it yet. */
  readonly pending: boolean;
}

/** People grouped by where they were met (V0.2's groupsOf). */
export interface FriendGroup {
  /** The place; "" for the group of those met elsewhere, last. */
  readonly label: string;
  /** When the latest of them was met. */
  readonly at: number;
  readonly people: readonly FriendPerson[];
}

/** What a person says of themselves. pol carries no profile records yet: both are left out. */
export interface FriendProfile {
  readonly name?: string;
  readonly bio?: string;
}

/** What a meeting code carries. */
export interface MeetCard {
  /** The DID of the person showing the code. */
  readonly did: string;
  /** The city it was shown in, when the person is in one. */
  readonly city?: string;
  /** A receipt: the CID of the half the person showing it signed for whoever scans it. */
  readonly half?: string;
}

/** Why a scanned code was not taken: not a meeting code, unreadable, my own, from another city, or a half that is not what it says. */
export type MeetRefusal = "kind" | "read" | "self" | "elsewhere" | "bad";

export type MeetResult = { readonly them: string } | { readonly err: MeetRefusal };

export interface FriendsApi {
  /** The person on this device; undefined when no identity is unlocked. */
  readonly me: string | undefined;
  /** The city the person is in; null until it has been read. */
  city(): { readonly id: string; readonly name: string } | null;
  /** Reads again. */
  load(): void;
  watch(listener: () => void): () => void;
  /** Everyone with a half either way, mine or theirs. */
  people(): readonly FriendPerson[];
  groups(list: readonly FriendPerson[]): readonly FriendGroup[];
  /** Whether the person lives in the city I am in now. */
  inCity(id: string): boolean;
  profile(id: string): FriendProfile;
  /** The name I go by, for the one across from me; "" while pol carries no profiles. */
  myName(): string;
  /** The name I gave this person, kept on this device only; "" when none. */
  petOf(id: string): string;
  /** The cities the person lives in, as far as this device knows: the city I am in, when they live there. */
  relation(id: string): { readonly cities: readonly { readonly id: string; readonly name: string }[] };
  /** My half has been handed over and an answer is awaited. Nothing is handed over yet (handOver), so never. */
  waiting(id: string): boolean;
  /** Calls `listener` with a person's DID when both halves have just come to stand. */
  onMet(listener: (who: string) => void): () => void;
  /** What my code carries now; for `them`, a receipt with my half for them, when I signed one. Null with no identity. */
  card(them?: string): MeetCard | null;
  /** Takes a scanned card: checks it and signs my half for its owner, unless I already have. */
  meet(card: MeetCard): Promise<MeetResult>;
  /** Signs my half. False when it stands already. */
  know(id: string): Promise<boolean>;
  /** Takes back my half. Their half stays theirs. */
  forget(id: string): Promise<void>;
  /** Names a person for myself, on this device only; "" clears it. */
  pet(id: string, name: string): Promise<void>;
  /** Says where we met, on my half. */
  where(id: string, where: string): Promise<void>;
  /**
   * Hands my half straight to the other person's device, so one scan makes
   * both halves (V0.2's drop, through V0.2's relay). pol carries nothing
   * between two devices yet: this always fails, and the receipt is the way.
   */
  handOver(them: string): Promise<never>;
}

/** The longest place a half says it met at (V0.2's WHERE_MAX). */
export const WHERE_MAX = 80;
/** The longest name given to a person. */
export const PET_MAX = 40;

const MEET = "pol:meet:";
const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,200}$/;
// A CID as text; what it names is looked up among the records held here, so its shape is only kept short and plain.
const CID = /^[A-Za-z0-9-]{1,128}$/;

/** Whether `text` reads as a DID. */
export const isDid = (text: string): boolean => DID.test(text);

/** The text of a meeting code, for a QR. */
export function meetCode(card: MeetCard): string {
  return (
    MEET +
    JSON.stringify({
      d: card.did,
      ...(card.city === undefined ? {} : { c: card.city }),
      ...(card.half === undefined ? {} : { h: card.half }),
    })
  );
}

/** Reads a meeting code: the card it carries, or why it is none. Checks its shape only; who signed what is checked in the app. */
export function readMeetCode(text: string): MeetCard | { readonly err: "kind" | "read" } {
  const code = text.trim();
  if (!code.startsWith(MEET)) return { err: "kind" };
  let raw: unknown;
  try {
    raw = JSON.parse(code.slice(MEET.length));
  } catch {
    return { err: "read" };
  }
  if (raw === null || typeof raw !== "object") return { err: "read" };
  const { d, c, h } = raw as { d?: unknown; c?: unknown; h?: unknown };
  if (typeof d !== "string" || !isDid(d)) return { err: "read" };
  if (c !== undefined && (typeof c !== "string" || !isDid(c))) return { err: "read" };
  if (h !== undefined && (typeof h !== "string" || !CID.test(h))) return { err: "read" };
  return { did: d, ...(c === undefined ? {} : { city: c }), ...(h === undefined ? {} : { half: h }) };
}
