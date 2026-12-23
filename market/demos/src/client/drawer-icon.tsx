import type { ReactNode } from "react";

const paths = {
  bell: "M6 10a6 6 0 1 1 12 0q0 4 2 7H4q2-3 2-7M10 20q2 2 4 0M12 2v2",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  location: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  reply: "M10 5l-7 7 7 7M3 12h11c5 0 7 2 7 7",
  open: "M6 18 18 6M7 6h11v11",
  more: "M5 12h.2M12 12h.2M19 12h.2",
  bots: "M4 6h16M4 12h16M4 18h10",
  all: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm8 .5a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6ZM3.5 19.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5M15.5 15c2.4.2 4.5 1.9 4.5 4.5",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  edit: "m4 16-1 5 5-1L20 8a2.8 2.8 0 0 0-4-4L4 16Zm10-10 4 4",
  apps: "M4 4h6v6H4zM4 14h6v6H4zM14 14h6v6h-6zM14 7h6m-3-3v6",
  pass: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 10h4m-4 4h10",
  check: "m5 12 5 5L20 7",
  chevron: "m9 6 6 6-6 6",
  settings:
    "M10 3h4l.6 2.2 2 .9 2-.9 2.2 3.6-1.6 1.8v2.8l1.6 1.8-2.2 3.6-2-.9-2 .9L14 21h-4l-.6-2.2-2-.9-2 .9-2.2-3.6 1.6-1.8v-2.8L3.2 8.8l2.2-3.6 2 .9 2-.9ZM15.2 12a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 0 1 6.4 0Z",
  close: "m6 6 12 12M6 18 18 6",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15.5 15.5 21 21",
  filter: "M3 6h18M6 12h12M10 18h4",
  star: "m12 3 2.9 5.9 6.5 1-4.7 4.6 1.1 6.4-5.8-3-5.8 3 1.1-6.4-4.7-4.6 6.5-1Z",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4q0 1 1 1h14q1 0 1-1v-4",
  page: "M6 3h8l5 5v12q0 1-1 1H6q-1 0-1-1V4q0-1 1-1Zm7 0v6h6M9 13h6m-6 4h5",
  file: "M6 3h8l5 5v12q0 1-1 1H6q-1 0-1-1V4q0-1 1-1Zm7 0v6h6",
  book: "M5 4.5A2.5 2.5 0 0 1 7.5 2H19v20H7.5A2.5 2.5 0 0 1 5 19.5v-15ZM5 17.5A2.5 2.5 0 0 1 7.5 15H19",
  skill: "m11 4 2.2 6 5.8 2-5.8 2L11 20l-2-6-6-2 6-2Zm7-2v5m-2.5-2.5h5",
  attachment: "M8.5 12.5 16 5a3.5 3.5 0 0 1 5 5l-9.4 9.4a5.5 5.5 0 1 1-7.8-7.8l8.7-8.7m-4 9.6a1.5 1.5 0 1 0 2.1 2.1L17 8",
  routine: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3 2",
  command: "m5 7 5 5-5 5M12 18h7",
  tool: "M14.5 6.5a4 4 0 0 1 5-1l-2.7 2.7 1 2.8 2.7-2.7a4 4 0 0 1-5.6 4.4L8 19.6A2.2 2.2 0 0 1 4.6 16l7-6.8a4 4 0 0 1 2.9-2.7Z",
  thought: "M9 18h6m-5 3h4M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3Z",
  telegram: "M21.5 3.5 2.5 10.7l6.4 2.4 2.4 6.4 3.5-3.7 4.4 3.2L21.5 3.5ZM8.9 13.1l9.2-6.5-6.6 8.3",
};

export function DrawerIcon({ icon, filled = false }: { readonly icon: keyof typeof paths; readonly filled?: boolean }): ReactNode {
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      strokeWidth={icon === "more" ? 3 : 1.7}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill={filled ? "currentColor" : "none"}
      aria-hidden="true"
    >
      <path d={paths[icon]} />
    </svg>
  );
}
