import { declareTypes } from "@pol/app-kit";

export const types = declareTypes([
  { type: "space/item", word: "Spaces", reach: "public", growth: "state", sign: "office" },
  { type: "space/hold", word: "Spaces", reach: "public", growth: "state" },
  { type: "space/review", word: "Spaces", reach: "public", growth: "state", sign: "office", key: "the hold's id" },
  { type: "space/policy", word: "空间权限", reach: "public", growth: "state", sign: "office", key: "the space's id" },
  { type: "space/checkin", word: "空间签到", reach: "public", growth: "state", key: "the hold's id" },
  { type: "spaces/venue", word: "签到密钥", reach: "device", growth: "state", key: "the space's id" },
]);
