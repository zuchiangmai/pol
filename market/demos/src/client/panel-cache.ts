import { hashCommandInput } from "@pol/app-kit";
import type { BoundCommands } from "@pol/ui";
import type { DemosModel, DemosSnapshot } from "../model.ts";
import type { BotMethod, CityNote, MailItem } from "../team.ts";
import type { SkillBook, WorkInbox } from "../work.ts";

type Commands = BoundCommands<DemosModel["commands"]>;

const MAX_PANEL_CACHE_ITEMS = 64;
const CHANNELS_SWR_THROTTLE_MS = 5_000;

interface CacheEntry<T> {
  readonly value: T;
  readonly fetchedAt: number;
}

export interface DemosWorkFace
  extends Pick<
    Commands,
    | "teamInbox"
    | "teamAction"
    | "cityBotNotes"
    | "changeCityBotNote"
    | "botSkills"
    | "editBotSkill"
    | "skills"
    | "dismissExample"
    | "saveSkill"
    | "removeSkill"
    | "shareSkill"
    | "workInbox"
    | "workDecision"
  > {
  readonly onWake?: (refresh: () => void) => () => void;
  readonly peekWorkInbox?: (cityId: string) => WorkInbox | undefined;
  readonly peekTeamInbox?: (input: {
    readonly cityId: string;
    readonly owner: string;
  }) => { readonly items: readonly MailItem[]; readonly requestId: string } | undefined;
  readonly peekSkills?: (snap: DemosSnapshot) => SkillBook | undefined;
  readonly peekBotSkills?: (input: {
    readonly cityId: string;
    readonly owner: string;
    readonly bot: string;
    readonly cityBot: boolean;
  }) => readonly BotMethod[] | undefined;
  readonly peekCityBotNotes?: (input: {
    readonly cityId: string;
    readonly owner: string;
    readonly bot: string;
  }) => readonly CityNote[] | undefined;
}

export function createPanelSwrCache(cmds: Commands, getSnap: () => DemosSnapshot, onWake?: (refresh: () => void) => () => void) {
  const entries = new Map<string, CacheEntry<unknown>>();
  let lastScope = "";
  let lastChannelsAt = 0;

  const currentScope = () => {
    const s = getSnap();
    return s.city && s.me && (s.canManageCity || s.canUseAssistant === true) && !s.cityClosed ? JSON.stringify([s.city, s.me]) : "";
  };

  const syncScope = (): string => {
    const scope = currentScope();
    if (scope !== lastScope) {
      entries.clear();
      lastChannelsAt = 0;
      lastScope = scope;
    }
    return scope;
  };

  const getCached = <T>(kind: string, keyPayload: Record<string, unknown>): T | undefined => {
    const scope = syncScope();
    if (!scope) return undefined;
    const key = `${kind}:${hashCommandInput({ scope, ...keyPayload })}`;
    const hit = entries.get(key);
    return hit ? (hit.value as T) : undefined;
  };

  const setCached = <T>(kind: string, keyPayload: Record<string, unknown>, value: T): void => {
    const scope = syncScope();
    if (!scope) return;
    const key = `${kind}:${hashCommandInput({ scope, ...keyPayload })}`;
    entries.delete(key);
    entries.set(key, { value, fetchedAt: Date.now() });
    if (entries.size > MAX_PANEL_CACHE_ITEMS) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
  };

  const deleteCachedPrefix = (kind: string): void => {
    const prefix = `${kind}:`;
    for (const key of [...entries.keys()]) {
      if (key.startsWith(prefix)) entries.delete(key);
    }
  };

  const skillsPayload = (s: DemosSnapshot) => ({
    city: s.city ?? "",
    me: s.me,
    bot: s.activeBot.id,
    project: s.learning?.current ?? "",
  });

  const work: DemosWorkFace = {
    ...(onWake ? { onWake } : {}),
    peekWorkInbox: (cityId) => getCached<WorkInbox>("workInbox", { cityId }),
    peekTeamInbox: ({ cityId, owner }) =>
      getCached<{ readonly items: readonly MailItem[]; readonly requestId: string }>("teamInbox", { cityId, owner }),
    peekSkills: (snap) => getCached<SkillBook>("skills", skillsPayload(snap)),
    peekBotSkills: ({ cityId, owner, bot, cityBot }) => getCached<readonly BotMethod[]>("botSkills", { cityId, owner, bot, cityBot }),
    peekCityBotNotes: ({ cityId, owner, bot }) => getCached<readonly CityNote[]>("cityBotNotes", { cityId, owner, bot }),

    async workInbox(input) {
      const res = await cmds.workInbox(input);
      if (res.ok && !input.cursor && !input.limit) {
        setCached("workInbox", { cityId: input.cityId }, res.data);
      } else if (!res.ok) {
        deleteCachedPrefix("workInbox");
      }
      return res;
    },
    async workDecision(input) {
      const res = await cmds.workDecision(input);
      if (res.ok) {
        const s = getSnap();
        if (s.city) setCached("workInbox", { cityId: s.city }, res.data);
      } else {
        deleteCachedPrefix("workInbox");
      }
      return res;
    },
    async teamInbox(input) {
      const res = await cmds.teamInbox(input);
      if (res.ok && !input.cursor && !input.limit) {
        setCached("teamInbox", { cityId: input.cityId, owner: input.owner }, { items: res.data.items, requestId: res.data.requestId });
      } else if (!res.ok) {
        deleteCachedPrefix("teamInbox");
      }
      return res;
    },
    async teamAction(input) {
      const res = await cmds.teamAction(input);
      if (res.ok) {
        const prev = getCached<{ readonly items: readonly MailItem[]; readonly requestId: string }>("teamInbox", {
          cityId: input.cityId,
          owner: input.owner,
        });
        if (prev) {
          setCached(
            "teamInbox",
            { cityId: input.cityId, owner: input.owner },
            {
              requestId: input.action === "send" ? "" : prev.requestId,
              items: [res.data, ...prev.items.filter((i) => i.id !== res.data.id)],
            },
          );
        }
      } else {
        deleteCachedPrefix("teamInbox");
      }
      return res;
    },
    async skills(input) {
      const payload = skillsPayload(getSnap());
      const res = await cmds.skills(input);
      if (res.ok && !input?.cursor && !input?.limit) {
        setCached("skills", payload, res.data);
      }
      return res;
    },
    async dismissExample(input) {
      const payload = skillsPayload(getSnap());
      const res = await cmds.dismissExample(input);
      if (res.ok) setCached("skills", payload, res.data);
      else deleteCachedPrefix("skills");
      return res;
    },
    async saveSkill(input) {
      const payload = skillsPayload(getSnap());
      const res = await cmds.saveSkill(input);
      if (res.ok) {
        const prev = getCached<SkillBook>("skills", payload);
        if (prev) {
          setCached("skills", payload, { ...prev, items: [res.data, ...prev.items.filter((i) => i.id !== res.data.id)] });
        }
      } else {
        deleteCachedPrefix("skills");
      }
      return res;
    },
    async removeSkill(input) {
      const payload = skillsPayload(getSnap());
      const res = await cmds.removeSkill(input);
      if (res.ok) {
        const prev = getCached<SkillBook>("skills", payload);
        if (prev) {
          setCached("skills", payload, { ...prev, items: prev.items.filter((i) => i.id !== input.id) });
        }
      } else {
        deleteCachedPrefix("skills");
      }
      return res;
    },
    async shareSkill(input) {
      const res = await cmds.shareSkill(input);
      if (res.ok) deleteCachedPrefix("workInbox");
      return res;
    },
    async botSkills(input) {
      const res = await cmds.botSkills(input);
      if (res.ok && !input.cursor && !input.limit) {
        setCached("botSkills", { cityId: input.cityId, owner: input.owner, bot: input.bot, cityBot: input.cityBot }, res.data.skills);
      }
      return res;
    },
    async editBotSkill(input) {
      const res = await cmds.editBotSkill(input);
      if (res.ok) {
        setCached("botSkills", { cityId: input.cityId, owner: input.owner, bot: input.bot, cityBot: input.cityBot }, res.data.skills);
      } else {
        deleteCachedPrefix("botSkills");
      }
      return res;
    },
    async cityBotNotes(input) {
      const res = await cmds.cityBotNotes(input);
      if (res.ok && !input.cursor && !input.limit) {
        setCached("cityBotNotes", { cityId: input.cityId, owner: input.owner, bot: input.bot }, res.data.memories);
      }
      return res;
    },
    async changeCityBotNote(input) {
      const res = await cmds.changeCityBotNote(input);
      deleteCachedPrefix("cityBotNotes");
      return res;
    },
  };

  const invalidateChannels = () => {
    lastChannelsAt = 0;
  };

  const channels: Commands["channels"] = async (input) => {
    const scope = syncScope();
    const s = getSnap();
    const now = Date.now();
    if (
      scope &&
      input?.scope === "self" &&
      !input.bot &&
      !input.cursor &&
      !input.limit &&
      lastChannelsAt > 0 &&
      now - lastChannelsAt < CHANNELS_SWR_THROTTLE_MS &&
      Array.isArray(s.imChannels)
    ) {
      const cachedChannels = s.imChannels.filter((c) => c.owner === s.me);
      return {
        ok: true,
        data: {
          channels: [...cachedChannels],
          ...(s.managedTelegramBotUsername ? { managedTelegramBotUsername: s.managedTelegramBotUsername } : {}),
        },
      };
    }
    const res = await cmds.channels(input);
    if (res.ok && input?.scope === "self" && !input.bot && !input.cursor && !input.limit) {
      lastChannelsAt = Date.now();
    }
    return res;
  };

  return { work, channels, invalidateChannels };
}
