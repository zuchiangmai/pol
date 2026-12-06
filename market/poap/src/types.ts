import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "poap/drop", word: "POAP", reach: "public", growth: "state" },
  { type: "poap/claim", word: "Claim POAP", reach: "public", growth: "state" },
  { type: "poap/grant", word: "POAP Airdrop", reach: "public", growth: "state" },
]);
