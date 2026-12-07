import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
  CommandDescriptor,
  CommandDescriptorMap,
  CommandToolJsonSchema,
  FieldDescription,
  MapFieldDescription,
} from "@pol/contract/outcome";

function isFieldDescription(value: unknown): value is FieldDescription {
  return value !== null && typeof value === "object" && !Array.isArray(value) && typeof (value as { type?: unknown }).type === "string";
}

function fieldToJsonSchema(desc: FieldDescription): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof desc.doc === "string") out.description = desc.doc;
  if (Array.isArray(desc.enum)) out.enum = desc.enum;
  switch (desc.type) {
    case "string":
      out.type = "string";
      if (typeof desc.min === "number") out.minLength = desc.min;
      if (typeof desc.max === "number") out.maxLength = desc.max;
      break;
    case "integer":
      out.type = "integer";
      if (typeof desc.min === "number") out.minimum = desc.min;
      if (typeof desc.max === "number") out.maximum = desc.max;
      break;
    case "boolean":
      out.type = "boolean";
      break;
    case "bytes":
      out.type = "string";
      out.contentEncoding = "base64url";
      break;
    case "link":
      out.type = "string";
      break;
    case "list":
      out.type = "array";
      if (isFieldDescription(desc.items)) out.items = fieldToJsonSchema(desc.items);
      if (typeof desc.min === "number") out.minItems = desc.min;
      if (typeof desc.max === "number") out.maxItems = desc.max;
      break;
    case "map":
      out.type = "object";
      if (desc.fields !== undefined && desc.fields !== null && typeof desc.fields === "object" && !Array.isArray(desc.fields)) {
        const props: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(desc.fields)) {
          if (isFieldDescription(v)) props[k] = fieldToJsonSchema(v);
        }
        out.properties = props;
      }
      if (Array.isArray(desc.req) && desc.req.length > 0) out.required = desc.req;
      break;
  }
  return out;
}

function descriptorsOf(raw: CommandDescriptorMap): CommandDescriptorMap {
  const out: Record<string, CommandDescriptor> = {};
  for (const [name, spec] of Object.entries(raw)) {
    out[name] = {
      doc: spec.doc,
      effect: spec.effect,
      args: spec.args as MapFieldDescription,
      ...(spec.ret ? { ret: spec.ret as MapFieldDescription } : {}),
      ...(spec.errs && Object.keys(spec.errs).length > 0 ? { errs: { ...spec.errs } } : {}),
      ...(spec.confirm ? { confirm: true } : {}),
    };
  }
  return out;
}

function toolsSchemaOf(appName: string, commands: CommandDescriptorMap): CommandToolJsonSchema[] {
  return Object.entries(commands).map(([call, spec]) => {
    const errEntries = spec.errs ? Object.entries(spec.errs) : [];
    const description =
      errEntries.length > 0 ? `${spec.doc} (Errors: ${errEntries.map(([word, text]) => `${word}: ${text}`).join("; ")})` : spec.doc;
    return {
      name: `${appName}.${call}`,
      description,
      effect: spec.effect,
      ...(spec.confirm ? { confirm: true } : {}),
      inputSchema: fieldToJsonSchema(spec.args),
      ...(spec.ret ? { outputSchema: fieldToJsonSchema(spec.ret) } : {}),
    };
  });
}

export interface AppSchemaEntry {
  readonly app: string;
  readonly title: string;
  readonly summary: string;
  readonly commands: CommandDescriptorMap;
  readonly tools: readonly CommandToolJsonSchema[];
}

interface MarketDistEntry {
  readonly name?: unknown;
  readonly title?: unknown;
  readonly summary?: unknown;
  readonly commands?: unknown;
}

const BUILTIN_APP_META: Readonly<Record<string, { readonly title: string; readonly summary: string }>> = {
  identity: { title: "Identity", summary: "Headless device identity keyring, login, recovery, and profile" },
  notes: { title: "Notes", summary: "Personal signed notes stored on this device" },
  passport: { title: "Passport", summary: "Your identity and the cities you live in or visit" },
  hall: { title: "Language & Data", summary: "Interface language and local storage usage on this device" },
  workshop: { title: "Workshop", summary: "Browse and install apps in the city" },
  push: { title: "Publish", summary: "Publish your own apps, release updates, or take them down" },
  services: { title: "Services", summary: "Configure service providers and their API keys" },
  vault: { title: "Vault", summary: "Import, export, and mirror your personal Pod data to disk" },
  log: { title: "Log", summary: "Verify, export, and import all signed records" },
  upgrade: { title: "Upgrade", summary: "Migrate V0.2 identities and records to V0.3" },
  bulletin: { title: "Bulletin", summary: "City notices, resident count, and today's activity" },
};

const BULLETIN_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  list: {
    doc: "List notices currently posted on the city bulletin board.",
    effect: "read",
    args: {
      type: "map",
      fields: {
        limit: { type: "integer", doc: "Maximum number of notices to return" },
        by: { type: "string", max: 128, doc: "Filter notices by author DID" },
        search: { type: "string", max: 256, doc: "Filter notices containing this text" },
        includeArchived: { type: "boolean", doc: "Include archived notices (default true)" },
      },
    },
    ret: {
      type: "map",
      req: ["canPost", "residents", "notices"],
      fields: {
        city: { type: "map", req: ["id", "name"], fields: { id: { type: "string" }, name: { type: "string" } } },
        canPost: { type: "boolean" },
        residents: { type: "integer" },
        notices: {
          type: "list",
          items: {
            type: "map",
            req: ["id", "code", "by", "at", "text", "pending"],
            fields: {
              id: { type: "string" },
              code: { type: "string" },
              by: { type: "string" },
              at: { type: "integer" },
              text: { type: "string" },
              pending: { type: "boolean" },
              archived: { type: "boolean" },
            },
          },
        },
      },
    },
  },
  today: {
    doc: "Return today's notices, events, and newly admitted resident count from local city state.",
    effect: "read",
    args: { type: "map" },
    ret: {
      type: "map",
      req: ["from", "to", "residents", "joined", "posted", "notices", "events"],
      fields: {
        city: { type: "map", req: ["id", "name"], fields: { id: { type: "string" }, name: { type: "string" } } },
        from: { type: "integer" },
        to: { type: "integer" },
        residents: { type: "integer" },
        joined: { type: "integer" },
        posted: { type: "integer" },
        notices: { type: "list", items: { type: "map" } },
        events: { type: "list", items: { type: "map" } },
      },
    },
  },
  post: {
    doc: "Post a new notice to the city bulletin board (coordinators only).",
    effect: "write",
    args: {
      type: "map",
      req: ["text"],
      fields: {
        text: { type: "string", max: 1000, doc: "Notice body text" },
        title: { type: "string", max: 80, doc: "Optional notice title" },
        pinned: { type: "boolean", doc: "Pin notice on the board" },
      },
    },
    ret: {
      type: "map",
      req: ["id", "code", "key", "text", "at"],
      fields: {
        id: { type: "string" },
        code: { type: "string" },
        key: { type: "string" },
        text: { type: "string" },
        at: { type: "integer" },
      },
    },
    errs: {
      invalid: "Notice text is empty or exceeds the maximum length.",
      forbidden: "Only coordinators can post notices.",
    },
  },
  takeDown: {
    doc: "Withdraw an active notice by short code or full record ID (coordinators only).",
    effect: "write",
    args: {
      type: "map",
      req: ["id"],
      fields: {
        id: { type: "string", max: 256, doc: "Notice short code, record key, or full did~key ID" },
      },
    },
    ret: {
      type: "map",
      req: ["removed", "id", "code"],
      fields: {
        removed: { type: "boolean" },
        id: { type: "string" },
        code: { type: "string" },
      },
    },
    errs: {
      forbidden: "Only coordinators can post notices.",
      not_found: "No active notice matches the given code or ID.",
    },
  },
};

const NOTES_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  list: {
    doc: "List personal notes stored on this device.",
    effect: "read",
    args: { type: "map" },
    ret: { type: "map", req: ["notes"], fields: { notes: { type: "list", items: { type: "map" } } } },
  },
  write: {
    doc: "Write and sign a new personal note on this device.",
    effect: "write",
    args: { type: "map", req: ["text"], fields: { text: { type: "string", max: 20_000, doc: "Note content to save" } } },
    ret: { type: "map", req: ["written"], fields: { written: { type: "boolean" } } },
    errs: { forbidden: "No identity is unlocked on this device." },
  },
  remove: {
    doc: "Remove a personal note by record key.",
    effect: "write",
    args: { type: "map", req: ["key"], fields: { key: { type: "string", max: 256, doc: "Record key of the note to remove" } } },
    ret: { type: "map", req: ["removed", "key"], fields: { removed: { type: "boolean" }, key: { type: "string" } } },
    errs: {
      forbidden: "No identity is unlocked on this device.",
      not_found: "No note with the given key exists on this device.",
    },
  },
};

const IDENTITY_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  whoami: {
    doc: "Return the active identity on this device, if any.",
    effect: "read",
    args: { type: "map" },
    ret: { type: "map", fields: { active: { type: "map" } } },
  },
  accounts: {
    doc: "List all accounts stored in this device's keyring.",
    effect: "read",
    args: { type: "map" },
    ret: { type: "map", req: ["accounts"], fields: { accounts: { type: "list", items: { type: "map" } } } },
  },
  create: {
    doc: "Create a new DID identity, save it to the device keyring, and unlock it.",
    effect: "write",
    args: {
      type: "map",
      fields: {
        name: { type: "string", max: 64, doc: "Optional city short name" },
        nickname: { type: "string", max: 80, doc: "Optional display nickname" },
        city: { type: "string", max: 128, doc: "Optional target city DID" },
        directory: { type: "string", max: 256, doc: "Optional PLC directory URL" },
        host: { type: "string", max: 256, doc: "Optional city host URL" },
        dev: { type: "boolean", doc: "Use development handle resolution" },
        submitPlc: { type: "boolean", doc: "Submit genesis operation to PLC directory (default true)" },
        saveRecovery: { type: "boolean", doc: "Mark recovery key as already backed up" },
      },
    },
    ret: {
      type: "map",
      req: ["did", "recoveryKey"],
      fields: {
        did: { type: "string" },
        name: { type: "string" },
        nickname: { type: "string" },
        recoveryKey: { type: "string" },
      },
    },
  },
  unlock: {
    doc: "Unlock an account from this device's keyring and make it active.",
    effect: "write",
    args: { type: "map", fields: { did: { type: "string", max: 128, doc: "DID of the account to unlock" } } },
    ret: { type: "map", fields: { active: { type: "map" } } },
  },
  signOut: {
    doc: "Deactivate the active identity on this device without deleting its key.",
    effect: "write",
    args: { type: "map" },
    ret: { type: "map", req: ["signedOut"], fields: { signedOut: { type: "boolean" } } },
  },
  removeAccount: {
    doc: "Permanently remove an account from this device's keyring.",
    effect: "write",
    confirm: true,
    args: {
      type: "map",
      fields: {
        did: { type: "string", max: 128, doc: "DID of the account to remove" },
        force: { type: "boolean", doc: "Remove even if the recovery key has not been marked saved" },
      },
    },
    ret: { type: "map", req: ["removed"], fields: { removed: { type: "boolean" }, did: { type: "string" } } },
  },
  receiveLogin: {
    doc: "Open a login relay room and wait to receive a sealed identity from another device.",
    effect: "write",
    args: {
      type: "map",
      fields: {
        host: { type: "string", max: 256, doc: "Relay host URL" },
        timeoutMs: { type: "integer", doc: "Maximum wait time in milliseconds" },
        intervalMs: { type: "integer", doc: "Polling interval in milliseconds" },
      },
    },
    ret: { type: "map", req: ["active"], fields: { active: { type: "map" } } },
  },
  previewGiveLogin: {
    doc: "Validate a login code and preview the target site and check number without sending the key.",
    effect: "read",
    args: {
      type: "map",
      req: ["code"],
      fields: {
        code: { type: "string", max: 2048, doc: "Login code or /link URL" },
        did: { type: "string", max: 128, doc: "Optional account DID to share" },
      },
    },
    ret: { type: "map" },
  },
  giveLogin: {
    doc: "Seal and send this device's identity to a receiving device's login code.",
    effect: "write",
    confirm: true,
    args: {
      type: "map",
      req: ["code"],
      fields: {
        code: { type: "string", max: 2048, doc: "Login code or /link URL" },
        did: { type: "string", max: 128, doc: "Optional account DID to share" },
      },
    },
    ret: { type: "map" },
  },
  recoverLogin: {
    doc: "Recover an identity on this device using its recovery key and rotate a fresh signing key.",
    effect: "write",
    args: {
      type: "map",
      req: ["account", "recoveryKey"],
      fields: {
        account: { type: "string", max: 256, doc: "Account DID, @handle, city short name, or zu-recovery URI" },
        recoveryKey: { type: "string", max: 512, doc: "Recovery key text" },
        directory: { type: "string", max: 256, doc: "Optional PLC directory URL" },
        dev: { type: "boolean", doc: "Use development handle resolution" },
      },
    },
    ret: { type: "map", req: ["active"], fields: { active: { type: "map" } } },
  },
  claimHandle: {
    doc: "Claim a city short name or PLC domain handle for the active identity.",
    effect: "write",
    args: {
      type: "map",
      fields: {
        handle: { type: "string", max: 256, doc: "City short name or domain handle to claim" },
        city: { type: "string", max: 128, doc: "Optional city DID" },
        directory: { type: "string", max: 256, doc: "Optional PLC directory URL" },
      },
    },
    ret: { type: "map", req: ["result"], fields: { result: { type: "string" } } },
  },
  setProfile: {
    doc: "Update the active identity's display nickname, handle, or avatar.",
    effect: "write",
    args: {
      type: "map",
      fields: {
        nickname: { type: "string", max: 80, doc: "Display nickname" },
        handle: { type: "string", max: 256, doc: "City short name or domain handle" },
        avatarBytes: { type: "bytes", max: 5_000_000, doc: "Raw avatar image bytes" },
        avatarMime: { type: "string", max: 128, doc: "MIME type for avatarBytes" },
        clearAvatar: { type: "boolean", doc: "Set true to remove the current avatar" },
        city: { type: "string", max: 128, doc: "Optional city DID" },
      },
    },
    ret: { type: "map", req: ["active"], fields: { active: { type: "map" } } },
  },
};

const PASSPORT_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  show: {
    doc: "Show.",
    effect: "read",
    args: { type: "map", fields: { who: { type: "string" }, city: { type: "string" } } },
  },
  listVisas: {
    doc: "Visas.",
    effect: "read",
    args: { type: "map", fields: { kind: { type: "string", enum: ["resident", "past", "held", "waiting", "visit"] } } },
  },
  code: {
    doc: "Code.",
    effect: "read",
    args: { type: "map", fields: { city: { type: "string" } } },
  },
  joinWith: {
    doc: "Hold.",
    effect: "write",
    args: { type: "map", req: ["code"], fields: { code: { type: "string" } } },
  },
  claimInvite: {
    doc: "Claim.",
    effect: "write",
    args: { type: "map", req: ["city"], fields: { city: { type: "string" }, keepHandle: { type: "boolean" } } },
  },
  acceptReserved: {
    doc: "Settle.",
    effect: "write",
    args: { type: "map", req: ["city", "keepHandle"], fields: { city: { type: "string" }, keepHandle: { type: "boolean" } } },
  },
  ask: {
    doc: "Ask.",
    effect: "write",
    args: {
      type: "map",
      req: ["city"],
      fields: { city: { type: "string" }, invitation: { type: "string" }, note: { type: "string" } },
    },
  },
  take: {
    doc: "Take.",
    effect: "write",
    args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
  },
  leave: {
    doc: "Leave.",
    effect: "write",
    confirm: true,
    args: { type: "map", req: ["city"], fields: { city: { type: "string" } } },
  },
};

const HALL_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  cities: { doc: "Cities.", effect: "read", args: { type: "map" } },
  current: { doc: "Current.", effect: "read", args: { type: "map" } },
  switch: { doc: "Switch.", effect: "write", args: { type: "map", req: ["city"], fields: { city: { type: "string" } } } },
  addCity: {
    doc: "Add.",
    effect: "write",
    args: {
      type: "map",
      req: ["did"],
      fields: { did: { type: "string" }, name: { type: "string" }, handle: { type: "string" }, host: { type: "string" } },
    },
  },
  quiet: {
    doc: "Mute.",
    effect: "write",
    args: { type: "map", req: ["city", "on"], fields: { city: { type: "string" }, on: { type: "boolean" } } },
  },
  forgetCity: { doc: "Forget.", effect: "write", args: { type: "map", req: ["city"], fields: { city: { type: "string" } } } },
  leave: { doc: "Leave.", effect: "write", confirm: true, args: { type: "map", req: ["city"], fields: { city: { type: "string" } } } },
  removeCity: {
    doc: "Remove.",
    effect: "write",
    confirm: true,
    args: { type: "map", req: ["city"], fields: { city: { type: "string" } } },
  },
  exportCity: { doc: "Export.", effect: "read", args: { type: "map", req: ["city"], fields: { city: { type: "string" } } } },
  recover: { doc: "Recover.", effect: "write", args: { type: "map" } },
  readSpace: { doc: "Quota.", effect: "write", args: { type: "map" } },
  setAppEnabled: {
    doc: "Toggle.",
    effect: "write",
    args: { type: "map", req: ["id", "on"], fields: { id: { type: "string" }, on: { type: "boolean" } } },
  },
  updateApp: { doc: "Update.", effect: "write", args: { type: "map", req: ["id"], fields: { id: { type: "string" } } } },
  uninstallApp: {
    doc: "Remove.",
    effect: "write",
    confirm: true,
    args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
  },
};

const WORKSHOP_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  list: {
    doc: "List.",
    effect: "read",
    args: {
      type: "map",
      fields: { search: { type: "string" }, category: { type: "string" }, includeDown: { type: "boolean" } },
    },
  },
  installed: {
    doc: "Installed.",
    effect: "read",
    args: { type: "map", fields: { enabledOnly: { type: "boolean" } } },
  },
  visit: { doc: "Visit.", effect: "write", args: { type: "map", req: ["city"], fields: { city: { type: "string" } } } },
  install: { doc: "Install.", effect: "write", args: { type: "map", req: ["app"], fields: { app: { type: "string" } } } },
  enable: { doc: "Enable.", effect: "write", args: { type: "map", req: ["app"], fields: { app: { type: "string" } } } },
  disable: { doc: "Disable.", effect: "write", args: { type: "map", req: ["app"], fields: { app: { type: "string" } } } },
  remove: { doc: "Remove.", effect: "write", confirm: true, args: { type: "map", req: ["app"], fields: { app: { type: "string" } } } },
  update: { doc: "Update.", effect: "write", args: { type: "map", req: ["app"], fields: { app: { type: "string" } } } },
  setDefault: {
    doc: "Default.",
    effect: "write",
    args: { type: "map", req: ["app", "on"], fields: { app: { type: "string" }, on: { type: "boolean" } } },
  },
  setDesk: {
    doc: "Home.",
    effect: "write",
    args: { type: "map", req: ["app", "on"], fields: { app: { type: "string" }, on: { type: "boolean" } } },
  },
  setDown: {
    doc: "Takedown.",
    effect: "write",
    confirm: true,
    args: { type: "map", req: ["app", "on"], fields: { app: { type: "string" }, on: { type: "boolean" } } },
  },
};

const PUSH_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  list: {
    doc: "List.",
    effect: "read",
    args: { type: "map", fields: { status: { type: "string", enum: ["published", "withdrawn", "takenDown"] } } },
  },
  inspect: {
    doc: "Inspect.",
    effect: "read",
    args: {
      type: "map",
      req: ["name"],
      fields: { name: { type: "string" }, code: { type: "string" }, bytes: { type: "bytes" } },
    },
  },
  publish: {
    doc: "Publish.",
    effect: "write",
    confirm: true,
    args: {
      type: "map",
      req: ["name", "title", "version"],
      fields: {
        name: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        category: { type: "string" },
        version: { type: "string" },
        color: { type: "string" },
        icon: { type: "string" },
        code: { type: "string" },
        bytes: { type: "bytes" },
      },
    },
  },
  release: {
    doc: "Release.",
    effect: "write",
    confirm: true,
    args: {
      type: "map",
      req: ["app", "title", "version"],
      fields: {
        app: { type: "string" },
        notes: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        category: { type: "string" },
        version: { type: "string" },
        color: { type: "string" },
        icon: { type: "string" },
        code: { type: "string" },
        bytes: { type: "bytes" },
      },
    },
  },
  unpublish: {
    doc: "Withdraw.",
    effect: "write",
    confirm: true,
    args: { type: "map", req: ["app"], fields: { app: { type: "string" }, withdraw: { type: "boolean" } } },
  },
};

const SERVICES_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  status: { doc: "Service providers, keys, and personal AI.", effect: "read", args: { type: "map" } },
  list: { doc: "List services.", effect: "read", args: { type: "map", fields: { service: { type: "string" } } } },
  choose: {
    doc: "Choose service source.",
    effect: "write",
    args: { type: "map", req: ["service"], fields: { service: { type: "string" }, source: { type: "string" } } },
  },
  setKey: {
    doc: "Save local key.",
    effect: "write",
    args: { type: "map", req: ["name", "value"], fields: { name: { type: "string" }, value: { type: "string" } } },
  },
  deleteKey: {
    doc: "Delete local key.",
    effect: "write",
    args: { type: "map", req: ["name"], fields: { name: { type: "string" } } },
  },
  importEnv: {
    doc: "Import .env pairs.",
    effect: "write",
    args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
  },
  configurePersonalAi: {
    doc: "Configure personal AI.",
    effect: "write",
    args: {
      type: "map",
      req: ["label", "baseUrl", "model"],
      fields: {
        label: { type: "string" },
        baseUrl: { type: "string" },
        model: { type: "string" },
        key: { type: "string" },
        activate: { type: "boolean" },
      },
    },
  },
  clearPersonalAi: { doc: "Remove personal AI.", effect: "write", args: { type: "map" } },
};

const VAULT_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  status: { doc: "Local vault counts and folder status.", effect: "read", args: { type: "map" } },
  exportCar: {
    doc: "Export vault as CAR bytes.",
    effect: "read",
    args: {
      type: "map",
      fields: {
        scope: { type: "string", enum: ["mine", "all"] },
        includeFiles: { type: "boolean" },
        includeLocalData: { type: "boolean" },
        passphrase: { type: "string" },
      },
    },
    ret: { type: "map", req: ["bytes", "byteLength"], fields: { bytes: { type: "bytes" }, byteLength: { type: "integer" } } },
  },
  exportReadable: {
    doc: "Export vault as readable JSON.",
    effect: "read",
    args: { type: "map", fields: { scope: { type: "string", enum: ["mine", "all"] } } },
  },
  previewArchive: {
    doc: "Preview CAR or JSON archive bytes.",
    effect: "read",
    args: { type: "map", req: ["bytes"], fields: { bytes: { type: "bytes" } } },
  },
  importCar: {
    doc: "Import CAR or JSON archive bytes.",
    effect: "write",
    args: {
      type: "map",
      req: ["bytes"],
      fields: { bytes: { type: "bytes" }, syncToCity: { type: "boolean" }, passphrase: { type: "string" } },
    },
  },
  rotateKey: {
    doc: "Rotate personal vault keyring.",
    effect: "write",
    confirm: true,
    args: { type: "map" },
    ret: { type: "map", req: ["currentKv", "versions"], fields: { currentKv: { type: "integer" }, versions: { type: "integer" } } },
  },
  verify: { doc: "Verify local vault records.", effect: "read", args: { type: "map" } },
  inspect: {
    doc: "Inspect vault entry or raw record.",
    effect: "read",
    args: { type: "map", req: ["id"], fields: { id: { type: "string" }, raw: { type: "boolean" } } },
  },
  sync: {
    doc: "Sync vault with city host.",
    effect: "write",
    args: {
      type: "map",
      req: ["action"],
      fields: { action: { type: "string", enum: ["hostSpace", "pinFiles", "recover", "pushPortable"] } },
    },
  },
  clear: {
    doc: "Clear city cache or local type.",
    effect: "write",
    args: { type: "map", fields: { cityDid: { type: "string" }, space: { type: "string" }, type: { type: "string" } } },
  },
  folder: {
    doc: "Control local disk mirror folder.",
    effect: "write",
    args: { type: "map", req: ["action"], fields: { action: { type: "string", enum: ["connect", "reconnect", "sync", "disconnect"] } } },
  },
};

const LOG_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  query: {
    doc: "Query local signed records.",
    effect: "read",
    args: {
      type: "map",
      fields: {
        type: { type: "string" },
        by: { type: "string" },
        to: { type: "string" },
        pendingOnly: { type: "boolean" },
        limit: { type: "integer" },
      },
    },
  },
  inspect: { doc: "Inspect record JSON by CID.", effect: "read", args: { type: "map", req: ["id"], fields: { id: { type: "string" } } } },
  verify: { doc: "Verify all local records.", effect: "read", args: { type: "map" } },
  export: {
    doc: "Export pol/records JSON.",
    effect: "read",
    args: { type: "map", fields: { kind: { type: "string", enum: ["all", "mine"] } } },
  },
  import: {
    doc: "Import pol/records JSON.",
    effect: "write",
    args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
  },
  transfer: {
    doc: "In-person record transfer.",
    effect: "write",
    args: { type: "map", req: ["direction"], fields: { direction: { type: "string", enum: ["give", "take"] } } },
  },
};

const UPGRADE_STATIC_DESCRIPTORS: CommandDescriptorMap = {
  status: { doc: "V0.2 upgrade status.", effect: "read", args: { type: "map" } },
  inspect: { doc: "Inspect V0.2 identities.", effect: "read", args: { type: "map", fields: { id: { type: "string" } } } },
  readKey: { doc: "Parse V0.2 recovery key.", effect: "write", args: { type: "map", req: ["text"], fields: { text: { type: "string" } } } },
  migrate: {
    doc: "Migrate V0.2 identity to V0.3.",
    effect: "write",
    confirm: true,
    args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
  },
  checkName: {
    doc: "Check handle availability.",
    effect: "read",
    args: { type: "map", req: ["name"], fields: { name: { type: "string" } } },
  },
  setName: {
    doc: "Claim short handle.",
    effect: "write",
    args: { type: "map", req: ["name"], fields: { name: { type: "string" } } },
  },
};

const STATIC_DESCRIPTORS: Readonly<Record<string, CommandDescriptorMap>> = {
  identity: IDENTITY_STATIC_DESCRIPTORS,
  notes: NOTES_STATIC_DESCRIPTORS,
  passport: PASSPORT_STATIC_DESCRIPTORS,
  hall: HALL_STATIC_DESCRIPTORS,
  workshop: WORKSHOP_STATIC_DESCRIPTORS,
  push: PUSH_STATIC_DESCRIPTORS,
  services: SERVICES_STATIC_DESCRIPTORS,
  vault: VAULT_STATIC_DESCRIPTORS,
  log: LOG_STATIC_DESCRIPTORS,
  upgrade: UPGRADE_STATIC_DESCRIPTORS,
  bulletin: BULLETIN_STATIC_DESCRIPTORS,
};

function isDescriptorMap(value: unknown): value is CommandDescriptorMap {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return false;
    const rec = item as Record<string, unknown>;
    return (
      typeof rec.doc === "string" &&
      (rec.effect === "read" || rec.effect === "write") &&
      rec.args !== null &&
      typeof rec.args === "object" &&
      (rec.args as { type?: unknown }).type === "map"
    );
  });
}

export function findMarketDistDir(startDir: string = import.meta.dirname): string | undefined {
  let dir = resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, "market", "dist");
    if (existsSync(join(candidate, "index.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const cwdCandidate = join(process.cwd(), "market", "dist");
  if (existsSync(join(cwdCandidate, "index.json"))) return cwdCandidate;
  return undefined;
}

function isHealthApp(name: string): boolean {
  return name === "health" || name.startsWith("health-");
}

function readMarketDistSchemas(marketDistDir: string | undefined): Map<string, AppSchemaEntry> {
  const out = new Map<string, AppSchemaEntry>();
  if (!marketDistDir) return out;
  const indexPath = join(marketDistDir, "index.json");
  if (!existsSync(indexPath)) return out;
  try {
    const raw: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as MarketDistEntry;
      if (typeof entry.name !== "string" || entry.name === "" || isHealthApp(entry.name)) continue;
      if (!isDescriptorMap(entry.commands) || Object.keys(entry.commands).length === 0) continue;
      const commands = descriptorsOf(entry.commands);
      out.set(entry.name, {
        app: entry.name,
        title: typeof entry.title === "string" ? entry.title : entry.name,
        summary: typeof entry.summary === "string" ? entry.summary : "",
        commands,
        tools: toolsSchemaOf(entry.name, commands),
      });
    }
  } catch {
    return out;
  }
  return out;
}

function toSchemaEntry(app: string, title: string, summary: string, commands: CommandDescriptorMap): AppSchemaEntry {
  return {
    app,
    title,
    summary,
    commands,
    tools: toolsSchemaOf(app, commands),
  };
}

function readSingleMarketDistSchema(app: string, marketDistDir: string | undefined): AppSchemaEntry | undefined {
  if (!marketDistDir || isHealthApp(app)) return undefined;
  const indexPath = join(marketDistDir, "index.json");
  if (!existsSync(indexPath)) return undefined;
  try {
    const raw: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
    if (!Array.isArray(raw)) return undefined;
    for (const item of raw) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as MarketDistEntry;
      if (entry.name !== app) continue;
      if (!isDescriptorMap(entry.commands) || Object.keys(entry.commands).length === 0) return undefined;
      const commands = descriptorsOf(entry.commands);
      return toSchemaEntry(
        entry.name,
        typeof entry.title === "string" ? entry.title : entry.name,
        typeof entry.summary === "string" ? entry.summary : "",
        commands,
      );
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function loadAllAppSchemas(marketDistDir: string | undefined = findMarketDistDir()): readonly AppSchemaEntry[] {
  const fromDist = readMarketDistSchemas(marketDistDir);
  for (const [app, descriptors] of Object.entries(STATIC_DESCRIPTORS)) {
    if (fromDist.has(app)) continue;
    const meta = BUILTIN_APP_META[app] ?? { title: app, summary: "" };
    fromDist.set(app, toSchemaEntry(app, meta.title, meta.summary, descriptors));
  }
  return [...fromDist.values()].sort((a, b) => (a.app < b.app ? -1 : a.app > b.app ? 1 : 0));
}

export function loadAppSchema(app: string, marketDistDir: string | undefined = findMarketDistDir()): AppSchemaEntry | undefined {
  const staticHit = STATIC_DESCRIPTORS[app];
  if (staticHit) {
    const meta = BUILTIN_APP_META[app] ?? { title: app, summary: "" };
    return toSchemaEntry(app, meta.title, meta.summary, staticHit);
  }
  return readSingleMarketDistSchema(app, marketDistDir);
}
