const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

export const HOLDER = { did: "did:zu:linxia", name: "林夏" } as const;

const page = (
  p: { readonly city: string; readonly name: string; readonly kind: "resident" | "past" | "held" | "waiting" | "visit" } & Partial<{
    about: string;
    hue: number;
    coordinator: boolean;
    here: boolean;
    handle: string;
    from: number;
    until: number;
    inviter: string;
    busy: boolean;
    error: string;
    closed: number;
    offline: boolean;
  }>,
) => ({
  about: "",
  hue: 28,
  coordinator: false,
  here: false,
  handle: "",
  from: undefined as number | undefined,
  until: undefined as number | undefined,
  inviter: "",
  busy: false,
  error: "",
  offline: false,
  ...p,
});

export const CITIES = [
  page({ city: "did:zu:mountain", name: "山中城", kind: "past", hue: 200, handle: "old", from: T0, until: T0 + 61 * DAY }),
  page({ city: "did:zu:nimman", name: "宁曼城", kind: "resident", hue: 28, here: true, handle: "linxia", from: T0 + 100 * DAY }),
  page({ city: "did:zu:seaside", name: "海边村", kind: "resident", hue: 160, coordinator: true, from: T0 + 120 * DAY }),
  page({ city: "did:zu:creek", name: "清溪镇", kind: "held", hue: 300, inviter: "周屿" }),
];

export const VISITING = [
  page({ city: "did:zu:nimman", name: "宁曼城", kind: "visit", here: true, about: "一座测试城，欢迎来访" }),
  page({ city: "did:zu:seaside", name: "海边村", kind: "waiting", hue: 160 }),
  page({ city: "did:zu:creek", name: "清溪镇", kind: "held", hue: 300, busy: true, error: "无法连接到城的主机" }),
];

export const CLOSED = [
  page({
    city: "did:zu:seaside",
    name: "海边村",
    kind: "past",
    hue: 160,
    handle: "aqing",
    from: T0,
    until: T0 + 80 * DAY,
    closed: T0 + 80 * DAY,
  }),
  page({ city: "did:zu:nimman", name: "宁曼城", kind: "resident", hue: 28, here: true, handle: "linxia", from: T0 + 100 * DAY }),
];

export const VISITING_OFFLINE = [
  page({ city: "did:zu:nimman", name: "宁曼城", kind: "visit", here: true, about: "一座测试城，欢迎来访", offline: true }),
];

export const GUEST = [page({ city: "did:zu:creek", name: "清溪镇", kind: "held", hue: 300 })];

export const CODE = "pol:passport:made-up-code";

export const MET = {
  who: "did:zu:zhouyu",
  name: "周屿",
  city: "did:zu:nimman",
  cityName: "宁曼城",
  standing: "resident",
} as const;

export const MET_OLD = {
  who: "did:zu:stranger00000000",
  name: "",
  city: "did:zu:far",
  cityName: "远方城",
  standing: "unknown",
  ago: 45_000,
} as const;
