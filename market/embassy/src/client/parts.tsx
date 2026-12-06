import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import {
  type ClipboardEvent,
  createElement,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EmbassyCity, EmbassyMotion, LogEntry, SocialPlatform } from "../model.ts";
import type { Names, T } from "./face.ts";
import type { Resident } from "./lib/people.ts";

function Contents({ children }: { readonly children: ReactNode }): ReactNode {
  return <span style={{ display: "contents" }}>{children}</span>;
}

const PATHS = {
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
    </>
  ),
  gate: (
    <>
      <path d="M5 21V8a7 7 0 0 1 14 0v13" />
      <path d="M3 21h18M9 21v-6a3 3 0 0 1 6 0v6" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M16 14.2c2.4.2 4 1.8 4.5 4.8" />
    </>
  ),
  log: (
    <>
      <path d="M7 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7" />
      <path d="M7 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2" />
      <path d="M9 9h7M9 13h7M9 17h4" />
    </>
  ),
  badge: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2.5" />
      <path d="M9.5 4V2.8h5V4" />
      <circle cx="12" cy="11" r="2.6" />
      <path d="M8.3 17.5c.7-1.7 2.1-2.6 3.7-2.6s3 .9 3.7 2.6" />
    </>
  ),
  flag: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h11l-2 4 2 4H5" />
    </>
  ),
  motion: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M14 3v5h5M9 13h7M9 17h5" />
    </>
  ),
  charter: (
    <>
      <rect x="6" y="2.5" width="12" height="19" rx="2" />
      <path d="M9 7h6M9 11h6M9 15h4" />
    </>
  ),
  down: (
    <>
      <path d="m6 9 6 6 6-6" />
    </>
  ),
  left: (
    <>
      <path d="m15 6-6 6 6 6" />
    </>
  ),
  right: (
    <>
      <path d="m9 6 6 6-6 6" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" />
    </>
  ),
  scan: (
    <>
      <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  check: (
    <>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </>
  ),
  x: (
    <>
      <path d="M6 6l12 12M18 6 6 18" />
    </>
  ),
  seal: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3Z" />
      <path d="m8.8 12 2.3 2.3 4.3-4.6" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3Z" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  visa: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <circle cx="12" cy="10" r="3" />
      <path d="M8 17h8" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5s1.1-6.1 3.6-8.5Z" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 8-8M16 7l2 2M14 9l2 2" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  app: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M9 12h6" />
    </>
  ),
  gauge: (
    <>
      <path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0" />
      <path d="m12 14 4-5" />
      <circle cx="12" cy="14" r="1.2" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h8M16 17h4" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="14" cy="17" r="2" />
    </>
  ),
} satisfies Readonly<Record<string, ReactElement>>;

export type IconName = keyof typeof PATHS;

export function Ico({ name, size = 20 }: { readonly name: IconName; readonly size?: number }): ReactNode {
  return (
    <Contents>
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flex: "none" }}
      >
        {PATHS[name]}
      </svg>
    </Contents>
  );
}

/** A person's sigil. */
export const Face = ({ id, size = 32 }: { readonly id: string; readonly size?: number }): ReactNode => (
  <Contents>
    <Sigil value={id} size={size} />
  </Contents>
);

const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
export function CityMark({ c, size = 36 }: { readonly c: Pick<EmbassyCity, "id" | "logo">; readonly size?: number }): ReactNode {
  return (
    <Contents>
      {LOGO.test(c.logo) ? (
        <img className="sigil logo" src={c.logo} width={size} height={size} alt="" draggable={false} />
      ) : (
        <Sigil value={c.id} size={size} />
      )}
    </Contents>
  );
}

export function Head({
  title,
  sub,
  serif,
  children,
}: {
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  readonly serif?: boolean;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="em-head">
      <h2 className={serif ? "em-serif" : undefined}>{title}</h2>
      {sub ? <span className="em-sub">{sub}</span> : null}
      <span className="grow" />
      {children}
    </header>
  );
}

export function Card({
  title,
  right,
  children,
  className = "",
}: {
  readonly title?: ReactNode;
  readonly right?: ReactNode;
  readonly children?: ReactNode;
  readonly className?: string;
}): ReactNode {
  return (
    <section className={`em-card ${className}`}>
      {title ? (
        <h3>
          {title}
          <span className="grow" />
          {right}
        </h3>
      ) : null}
      {children}
    </section>
  );
}

export const ScanButton = ({ t, onClick }: { readonly t: T; readonly onClick: () => void }): ReactNode => (
  <button type="button" className="em-b ghost" onClick={onClick}>
    <Ico name="scan" size={18} />
    <span className="em-hide">{t("Scan Application Code")}</span>
  </button>
);
export const InviteButton = ({ t, onClick }: { readonly t: T; readonly onClick: () => void }): ReactNode => (
  <button type="button" className="em-b primary" onClick={onClick}>
    <Ico name="plus" size={18} />
    {t("Invite")}
  </button>
);

export const toReview = (t: T): string => t("To review", { $ctx: "Join application: waiting for coordinator review" });

export const when = (at: number | undefined): string => (at ? fmt.date(at) : "");
/** The start of a DID, in fours: what a person's account reads as. */
export const acct = (id: string): string => id.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
const DAYMS = 864e5;
export const daysSince = (at: number, now = Date.now()): number => Math.max(0, Math.floor((now - at) / DAYMS));
export const sinceText = (t: T, at: number, now = Date.now()): string => {
  const n = daysSince(at, now);
  return n ? t("{n, plural, one {# day} other {# days}}", { n }) : t("Today");
};
export const daysLeft = (until: number, now = Date.now()): number => Math.max(1, Math.ceil((until - now) / DAYMS));

export function viaLine(t: T, names: Names, p: Pick<Resident, "via">): string {
  if (p.via.kind === "found") return "";
  if (p.via.kind === "link") return t("Via {who}’s invite link", { who: names.of(p.via.by) });
  return t("Admitted by {who}", { who: names.of(p.via.by) });
}
export const roles = (t: T, p: Pick<Resident, "role" | "curator" | "inviter">): string[] => [
  ...(p.role === "coord" ? [t("Coordinator")] : []),
  ...(p.curator ? [t("Curator")] : []),
  ...(p.inviter ? [t("Inviter")] : []),
];
export const RoleTags = ({ t, p }: { readonly t: T; readonly p: Resident }): ReactNode => (
  <>
    {roles(t, p).map((r) => (
      <i key={r} className="em-tag on">
        {r}
      </i>
    ))}
  </>
);
export const viaTag = (t: T, k: string): string =>
  k === "link"
    ? t("Link", { $ctx: "How a resident joined: through an invitation link" })
    : t("Applied", { $ctx: "How a resident joined: admitted after applying" });

export const motionTitle = (t: T, names: Names, m: Pick<EmbassyMotion, "kind" | "who" | "on">): string =>
  m.kind === "remove"
    ? t("{who} is removed from this city", { who: names.of(m.who), $ctx: "Motion title: have this resident leave the city" })
    : m.on
      ? t("appointed {who} coordinator", { who: names.of(m.who) })
      : t("{who} steps down as coordinator", { who: names.of(m.who), $ctx: "Motion title: have this coordinator step down" });

export function logText(t: T, names: Names, e: LogEntry): string {
  const who = names.of(e.who ?? "");
  switch (e.type) {
    case "polis/edit": {
      const name = e.fields?.includes("name");
      const about = e.fields?.includes("about");
      return name && !about
        ? t("Changed the city’s name")
        : about && !name
          ? t("Changed the city’s description")
          : t("Changed the city’s name and description");
    }
    case "polis/logo":
      return e.on ? t("changed the city logo") : t("removed the city logo");
    case "polis/open":
      return e.open ? t("listed this city publicly") : t("stopped listing this city publicly");
    case "polis/keys": {
      const what =
        {
          deepseek: "DeepSeek",
          soniox: "Soniox",
          openrouter: "OpenRouter",
          openai: "OpenAI",
          anthropic: "Anthropic",
          gemini: "Google Gemini",
          groq: "Groq",
          zhipu: "智谱 BigModel",
          elevenlabs: "ElevenLabs",
          brave: "Brave Search",
          tavily: "Tavily",
          exa: "Exa",
          bocha: "博查 Bocha",
          twitterapi: "TwitterAPI.io",
          socialdata: "SocialData",
          justoneapi: "JustOneAPI",
          tikhub: "TikHub",
          youtube: "YouTube Data",
          github: "GitHub Token",
          neynar: "Farcaster (Neynar)",
          x: "X",
          ins: "Instagram",
          fb: "Facebook",
          threads: "Threads",
          farcaster: "Farcaster",
        }[e.what ?? ""] ||
        (e.what ?? "");
      return e.on === false
        ? t("{what} uses the server’s key again", {
            what,
            $ctx: "City log: the coordinator cleared the city's own key and now uses the one the host operator configured",
          })
        : t("replaced the {what} key", { what });
    }
    case "polis/invite":
      return t("Created an invite link");
    case "polis/revoke":
      return t("revoked an invite link");
    case "polis/admit":
      return e.via === "link" ? t("joined via an invite link") : t("admitted {who}", { who });
    case "polis/join":
      return t("applied to join");
    case "pol/admit":
      return e.on
        ? t("Switched to letting people join right away", {
            $ctx: "City log: the coordinator changed the join method to applying, where applicants become residents immediately",
          })
        : t("Switched to reviewing each application to join", {
            $ctx: "City log: a coordinator switched joining to case-by-case review by coordinators",
          });
    case "polis/leave":
      return t("Leave This City");
    case "polis/delist":
      if (!e.name) return e.on ? t("Unpublished an app in this city") : t("Republished an app in this city");
      return e.on ? t("Unpublished “{name}” in this city", { name: e.name }) : t("Republished “{name}” in this city", { name: e.name });
    case "polis/default":
      if (!e.name) return e.on ? t("Made an app a default install in this city") : t("Stopped installing an app by default");
      return e.on
        ? t("Made “{name}” a default install in this city", { name: e.name })
        : t("Stopped installing “{name}” by default", { name: e.name });
    case "polis/coord":
      return e.approve
        ? e.on
          ? t("agreed to appoint {who} coordinator", { who })
          : t("agreed that {who} step down", { who, $ctx: "City log: the signer agreed that this coordinator step down" })
        : e.pending
          ? e.on
            ? t("proposed appointing {who} coordinator", { who })
            : t("proposed that {who} step down", {
                who,
                $ctx: "City log: the signer proposed that this coordinator step down, still awaiting votes",
              })
          : e.on
            ? t("appointed {who} coordinator", { who })
            : e.who === e.by
              ? t("stepped down as coordinator", { $ctx: "City log: the signer stepped down as coordinator themselves (name shown first)" })
              : t("proposed that {who} step down · in effect", {
                  who,
                  $ctx: "City log: the signer proposed that this coordinator step down, enough votes, now stepped down",
                });
    case "polis/remove":
      return e.approve
        ? t("agreed to remove {who} from this city", {
            who,
            $ctx: "City log: the signer agreed that this resident be removed from the city",
          })
        : e.pending
          ? t("proposed removing {who} from this city", {
              who,
              $ctx: "City log: the signer proposed removing this resident from the city, still awaiting votes",
            })
          : t("proposed removing {who} from this city · in effect", {
              who,
              $ctx: "City log: the signer proposed removing this resident from the city, enough votes, now removed",
            });
    case "polis/curator":
      return e.on
        ? t("appointed {who} curator", { who })
        : t("had {who} step down as curator", { who, $ctx: "City log: the signing coordinator removed this person as curator" });
    case "polis/inviter":
      return e.on
        ? t("appointed {who} inviter", { who })
        : t("had {who} step down as inviter", { who, $ctx: "City log: the signing coordinator removed this person as inviter" });
    case "polis/review":
      return e.on
        ? t("approved “{title}”", { title: e.title || t("No name") })
        : t("Rejected “{title}”", { title: e.title || t("No name") });
    default:
      return e.type;
  }
}
export const KINDS = (t: T): readonly (readonly [string, string])[] => [
  ["", t("All")],
  ["gate", t("Joining", { $ctx: "City log category: applications and admission" })],
  ["invite", t("Invite")],
  ["coord", t("Coordinator")],
  ["events", t("Events", { $ctx: "City log category: curators, and approving or returning events" })],
  ["look", t("Appearance")],
  ["apps", t("Apps", { $ctx: "City log category: this city's default installs and removals" })],
  ["server", t("Services and Keys", { $ctx: "Embassy section: AI, transcription services and their keys on this city's host" })],
];

/** Display titles of the six social platforms supported by city social publishing. */
export const SOCIAL_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

/** Ordered list of social platforms shown in Embassy's account binding selector. */
export const SOCIAL_ORDER: readonly SocialPlatform[] = ["x", "ins", "fb", "threads", "bsky", "farcaster"];

/** The city's keyed services, by key kind: the provider's name, and what the key does for the city. */
export const KEYS = (t: T): Readonly<Record<string, readonly [string, string]>> => ({
  deepseek: [
    "DeepSeek",
    t("Opinion summaries, machine-translated fill-ins and Echo’s judgments", {
      $ctx: "City key: what the DeepSeek key does for this city (posters, minutes; Echo judging whether a post is about this event)",
    }),
  ],
  soniox: [
    "Soniox",
    t("Transcription", { $ctx: "City key: what the Soniox key does for this city, turning speech into text while recording" }),
  ],
  openrouter: [
    "OpenRouter",
    t("Event badges and Echo’s web search", {
      $ctx: "City key: what the OpenRouter key does for this city, drawing event badges; Echo uses it to search the web",
    }),
  ],
});
/**
 * The social platforms whose application credentials the city keeps (zumind 0179), by platform: the platform's name,
 * what the credentials do for the city, and each credential's name (svc-social `keys`) with how the platform's
 * console calls it. Bluesky needs none.
 */
export const APP_KEYS = (t: T): Readonly<Record<string, readonly [string, string, readonly (readonly [string, string])[]]>> => ({
  x: [
    "X",
    t("Residents connect X accounts, post and schedule", {
      $ctx: "City key: what the X developer app's Client ID and Client Secret do for this city",
    }),
    [
      ["clientId", "Client ID"],
      ["clientSecret", "Client Secret"],
    ],
  ],
  ins: [
    "Instagram",
    t("Residents connect Instagram accounts and publish photo posts", {
      $ctx: "City key: what the Instagram app's ID and secret do for this city",
    }),
    [
      [
        "configId",
        t("Unified Login Config ID", {
          $ctx: "Instagram Unified Login configuration ID (Config ID), generated in the Meta developer console",
        }),
      ],
      ["appId", t("App ID (leave empty to reuse Facebook)", { $ctx: "Instagram App ID; if left empty, the Facebook App ID is reused" })],
      [
        "appSecret",
        t("App secret (leave empty to reuse Facebook)", { $ctx: "Instagram App Secret; if left empty, the Facebook App Secret is reused" }),
      ],
    ],
  ],
  fb: [
    "Facebook",
    t("Residents connect Facebook Pages and publish posts", { $ctx: "City key: what the Facebook app's ID and secret do for this city" }),
    [
      ["appId", t("App ID", { $ctx: "Instagram App ID, found in the Meta developer console" })],
      ["appSecret", t("App secret", { $ctx: "Instagram App Secret, found in the Meta developer console" })],
    ],
  ],
  threads: [
    "Threads",
    t("Residents connect Threads accounts, post and schedule", {
      $ctx: "City key: what the Threads app's ID and secret do for this city",
    }),
    [
      ["appId", t("Threads App ID", { $ctx: "Threads App ID, found in the Meta developer console under App settings > Basic" })],
      [
        "appSecret",
        t("Threads App secret", { $ctx: "Threads App Secret, found in the Meta developer console under App settings > Basic" }),
      ],
    ],
  ],
  farcaster: [
    "Farcaster",
    t("Residents connect Farcaster accounts and post", { $ctx: "City key: what the Neynar API key does for this city" }),
    [["apiKey", t("{name} key", { name: "Neynar API" })]],
  ],
});
/**
 * The services a city's host may run (embassy.ts CITY_SERVICES, and the social row): each row's id, its name, what it
 * does for the city, and what stops when a coordinator turns it off (zumind 0182), said before they do.
 */
export const CITY_SVC = (t: T): readonly (readonly [string, string, string, string])[] => [
  [
    "ai",
    "AI",
    t("Opinion summaries, machine-translated fill-ins and Echo’s judgments", {
      $ctx: "City key: what the DeepSeek key does for this city (posters, minutes; Echo judging whether a post is about this event)",
    }),
    t("Opinion summaries, machine-translated fill-ins and Echo’s judgments will stop.", {
      $ctx: "Notice before turning off the AI service: which features stop working",
    }),
  ],
  [
    "stt",
    t("Speech to text"),
    t("Transcription", { $ctx: "City key: what the Soniox key does for this city, turning speech into text while recording" }),
    t("Recordings will no longer be transcribed.", { $ctx: "Notice before turning off the speech transcription service" }),
  ],
  [
    "zutalk",
    t("ZuTalk Live Captions & Quota"),
    t("Issues live caption tokens and runs community transcription, translation, and title extraction"),
    t("Residents will not be able to use this city's live captions and translation quota in ZuTalk"),
  ],
  [
    "art",
    t("Badge drawing"),
    t("Event badges and Echo’s web search", {
      $ctx: "City key: what the OpenRouter key does for this city, drawing event badges; Echo uses it to search the web",
    }),
    t("Events will no longer get badges, and Echo will no longer search the web.", {
      $ctx: "Notice before turning off the badge drawing service",
    }),
  ],
  [
    "echo",
    t("Echo Multi-Channel Discovery"),
    t("Searches event mentions across public communities, search engines, and social platforms"),
    t("Echo will not be able to run external multi-channel discovery or link snapshots"),
  ],
  [
    "link",
    t("Link previews"),
    t("Fetches titles, summaries and cover images of outside pages"),
    t("Outside links will no longer show a title, summary and image.", { $ctx: "Notice before turning off the link preview service" }),
  ],
  [
    "shot",
    t("Web screenshots"),
    t("Captures preview screenshots of personal sites and links"),
    t("Personal sites and links will no longer get preview screenshots.", { $ctx: "Notice before turning off the web screenshot service" }),
  ],
  [
    "geo",
    t("Place suggestions"),
    t("Searches event places and coordinates"),
    t("Places and coordinates will no longer be suggested when you enter an event’s place.", {
      $ctx: "Notice before turning off the place suggestion service",
    }),
  ],
  [
    "sola",
    "Social Layer",
    t("Syncs events from Social Layer"),
    t("Events will no longer sync from Social Layer.", { $ctx: "Notice before turning off the Social Layer service" }),
  ],
  [
    "social",
    t("Social posting", { $ctx: "Host service name: residents post from this city to X, Instagram, Bluesky and Farcaster" }),
    t("Residents connect X, Instagram, Bluesky and Farcaster accounts, post and schedule", {
      $ctx: 'What the host service "Social posting" does for this city',
    }),
    t("Residents won’t be able to post or schedule, and scheduled posts won’t go out.", {
      $ctx: "Notice before turning off social posting: scheduled posts that fall due while off are not sent and are marked failed when it is turned on again",
    }),
  ],
  [
    "live",
    t("Live Anonymous Pass"),
    t("Issues blind-signed live session passes and relays anonymous opinions"),
    t("Live sessions will not be able to issue anonymous passes"),
  ],
];
export const keyMark = (t: T, state: string): string =>
  ({
    ok: t("Working", { $ctx: "API key status: checked and working" }),
    low: t("Low balance", { $ctx: "API key status: working, but the account balance is below the alert threshold" }),
    empty: t("Balance used up", { $ctx: "API key status: account balance is used up, calls will be rejected" }),
    invalid: t("Key not valid", { $ctx: "API key status: key is wrong or has been revoked" }),
    unreachable: t("Couldn’t check", { $ctx: "API key status: this time the provider could not be reached to check" }),
    unknown: t("Not checked", { $ctx: "API key status: not checked yet" }),
  })[state] ?? "";
export function keyLine(t: T, city: string, kind: string, state: string): string {
  const name = ({ deepseek: "DeepSeek", soniox: "Soniox", openrouter: "OpenRouter" } as Readonly<Record<string, string>>)[kind] ?? kind;
  if (state === "empty")
    return t("{city}: The {name} balance is used up.", {
      city,
      name,
      $note:
        "city is the city's name; name is the provider (DeepSeek, OpenRouter, …). Found before starting that this key's balance has run out, so nothing starts",
    });
  if (state === "invalid")
    return t("{city}: The {name} API key isn’t valid.", {
      city,
      name,
      $note: "as above: the key is wrong or has been revoked, so nothing starts",
    });
  return "";
}

type Saved = Promise<boolean | string | undefined>;

const blank = (n: HTMLElement): boolean => /^\n*$/.test(n.textContent ?? "");

/**
 * A field edited in place (V0.2's Editable): a pause in typing, Enter (one line) or leaving it saves; what came back
 * shows for a moment. The text is set from `value` when it changes elsewhere and the field is not being typed in.
 * While it holds no text it says what goes there (`ph`, drawn by embassy.css from data-ph under data-empty).
 */
export function Editable({
  as: Tag = "span",
  value,
  onSave,
  ph = "",
  max = 0,
  multi = false,
  className,
  t,
}: {
  readonly as?: "span" | "p" | "h2";
  readonly value: string;
  readonly onSave: (v: string) => Saved;
  readonly ph?: string;
  readonly max?: number;
  readonly multi?: boolean;
  readonly className?: string;
  readonly t: T;
}): ReactNode {
  const ref = useRef<HTMLElement | null>(null);
  const m = useRef({
    saved: value,
    saving: false,
    again: false,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    flag: 0 as ReturnType<typeof setTimeout> | 0,
  });
  const save = useRef(onSave);
  save.current = onSave;
  const [empty, setEmpty] = useState(value === "");
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n) return;
    n.textContent = m.current.saved;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
    n.spellcheck = false;
  }, []);
  useLayoutEffect(() => {
    const n = ref.current;
    if (n && document.activeElement !== n && m.current.saved !== value) {
      n.textContent = value;
      m.current.saved = value;
      setEmpty(value === "");
    }
  }, [value]);
  const text = (): string => (ref.current?.textContent ?? "").replace(/\u00a0/g, " ").trim();
  const flag = (said: string, bad: boolean): void => {
    const n = ref.current;
    if (!n) return;
    n.dataset.flag = said;
    n.classList.toggle("bad", bad);
    clearTimeout(m.current.flag);
    m.current.flag = setTimeout(() => {
      delete n.dataset.flag;
    }, 1400);
  };
  const commit = async (): Promise<void> => {
    clearTimeout(m.current.timer);
    const n = ref.current;
    if (!n?.isConnected) return;
    if (m.current.saving) {
      m.current.again = true;
      return;
    }
    const v = text();
    if (!v) {
      n.textContent = "";
      setEmpty(true);
    }
    if (v === m.current.saved) return;
    m.current.saving = true;
    let r: boolean | string | undefined;
    try {
      r = await save.current(v);
    } catch (e) {
      r = e instanceof Error ? e.message : false;
    } finally {
      m.current.saving = false;
    }
    const ok = r !== false && typeof r !== "string";
    if (ok) m.current.saved = v;
    flag(ok ? t("Saved") : typeof r === "string" ? r : t("Couldn’t save."), !ok);
    if (m.current.again) {
      m.current.again = false;
      if (n.isConnected && text() !== v) void commit();
    }
  };
  const onInput = (e: FormEvent<HTMLElement>): void => {
    const n = e.currentTarget;
    if (max && (n.textContent ?? "").length > max) {
      n.textContent = (n.textContent ?? "").slice(0, max);
      const sel = getSelection();
      sel?.selectAllChildren(n);
      sel?.collapseToEnd();
    }
    setEmpty(blank(n));
    clearTimeout(m.current.timer);
    m.current.timer = setTimeout(() => void commit(), 700);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Enter" && !multi) {
      e.preventDefault();
      e.currentTarget.blur();
    }
    e.stopPropagation();
  };
  const onPaste = (e: ClipboardEvent<HTMLElement>): void => {
    e.preventDefault();
    const got = e.clipboardData.getData("text/plain") || "";
    document.execCommand("insertText", false, multi ? got : got.replace(/\s*\n\s*/g, " "));
  };
  const onBlur = (_e: FocusEvent<HTMLElement>): void => void commit();
  const attrs = {
    className,
    "data-edit": "v",
    "data-ph": ph,
    ...(max ? { "data-max": max } : {}),
    ...(multi ? { "data-multi": "" } : {}),
    ...(empty ? { "data-empty": "" } : {}),
  };
  return createElement(Tag, { ref, ...attrs, onInput, onKeyDown, onPaste, onBlur });
}
