/* pol: the part of V0.2's app catalog (src/apps/catalog.js, BUILTIN) the aide draws with: each app's id, name, art and
   colour, copied from its V0.2 manifest, for the small tiles on the cards and the apps the model may open. pol's
   catalog is the workshop's and is not the view's to read. */
export const BUILTIN = [
  { id: "events", name: "活动", art: "theatre", c: "#4E1F2B" },
  { id: "passport", name: "护照", art: "passport", c: "#1D3B6A" },
  { id: "embassy", name: "大使馆", art: "acropolis", c: "#4B5A2A" },
  { id: "curate", name: "策展", art: "pinakotheke", c: "#4A3A7A" },
  { id: "archive", name: "档案馆", art: "shelves", c: "#E8DCC2" },
  { id: "garden", name: "园地", art: "garden", c: "#D8A444" },
  { id: "friends", name: "友人", art: "symbolon", c: "#1F6F6B" },
  { id: "tape", name: "录制", art: "tablet", c: "#2B1416" },
  { id: "live", name: "现场", art: "bema", c: "#23201C" },
  { id: "echo", name: "回声", art: "echo", c: "#3B4A6B" },
  { id: "hall", name: "市政厅", art: "tholos", c: "#2A3B33" },
  { id: "sleep", name: "睡眠", art: "kline", c: "#1C2541" },
  { id: "kiln", name: "工坊", art: "stoa", c: "#C8643C" },
  { id: "local", name: "在地传输", art: "lampas", c: "#23445E" },
  { id: "clock", name: "水钟", art: "clepsydra", c: "#1E4E5C" },
  { id: "aide", name: "助手", art: "logographos", c: "#5A4331" },
].map((manifest) => ({ manifest }));
