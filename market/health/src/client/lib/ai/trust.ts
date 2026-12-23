import { HEALTH_BACKEND } from "@pol/health-kit/backend";

export interface Check {
  id: string;
  status: "pass" | "fail" | "skip" | "info";
  detail?: string;
}

const SERVED_BY: ReadonlyMap<string, string> = new Map([
  ["phala/deepseek-flash-uncensored-latest", "phala/deepseek-v4.1-flash-1214-uncensored"],
  ["deepseek/deepseek-flash-latest", "deepseek/deepseek-v4.1-flash-1214"],
]);

export const PHALA = {
  root: "https://inference.phala.com",
  model: "deepseek/deepseek-flash-latest",
  models: ["phala/deepseek-flash-uncensored-latest", "deepseek/deepseek-flash-latest"],
  servedBy: SERVED_BY,
  kmsK256: "026f8ca0d039b0b110583a126420fbc738c5bea4870175a2247f8ea22044635bee",
  kmsCa:
    "3059301306072a8648ce3d020106082a8648ce3d03010703420004ea1c6e8bc884ba04d64ca8ffe6ceb7d9e23d8e85fb261f31e31dd60bde7a28181ce327c6989d3263a2ca9abbe81dfa218dd7027df22eab479176396b0f4c637e",
  appOwner: "0x1f2309c1856b73821919dc3fee40845703c87d4c",
  rpcs: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"],
  reviewedGateway: ["e5b009c0d5c3dd7bb543d890b935463f49d892deadc6bda341c80ba9e1ae2e08"],
  upstreamKmsCa: [
    "3059301306072a8648ce3d020106082a8648ce3d03010703420004e8e325a477b0bf22800dc927a46c68638938d283fe73d1f9028eeac7028193f3470122193875f598b7addc503e534712ab437b4120776bbac32ddf8897f844ee",
    "3059301306072a8648ce3d020106082a8648ce3d03010703420004ea1c6e8bc884ba04d64ca8ffe6ceb7d9e23d8e85fb261f31e31dd60bde7a28181ce327c6989d3263a2ca9abbe81dfa218dd7027df22eab479176396b0f4c637e",
  ],
  upstreamRpcs: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"],
  upstreamApps: [
    "0xb8a4e3ed9324782a1327184c47049609ba4a6cd6",
    "0x9cf58b93a073030303b50de444769ad216759ae0",
    "0x013bae645e55def970b601a4d940706a023fd03e",
  ],
  upstreamOwner: "0x5a257d1c7a65a36ec5762a2dd493fe7c1aeead14",
  upstreamVerifier: "private-ai-verifier/phala-direct/v1",
  nrasProxy: `${HEALTH_BACKEND}/h/1/nras/gpu`,
  nrasIssuer: "https://nras.attestation.nvidia.com",
  nrasJwks: "https://nras.attestation.nvidia.com/.well-known/jwks.json",
  nvidiaIntermediates: [
    "30820122300d06092a864886f70d01010105000382010f003082010a0282010100c298e510ce5294fa22b3757c09641a6323090ed9986b6de7af212726a8be9076464c763f452b11517ac39d3e8240d08c4c0f0605332f3b30825857f851028f6eb7aab4399899c0f1527f1a8df99703c853246049c7bcc805692b98c4c88d5a6f5670e70e8a1f05757d2cf2a9a41eaf8d338f25f11ed53615f41c1d886769b1a789c7fddc6915c6e945abda10212f2ea6d44af48d02683ec4d08256c8a128f17fae4b0664ad70932e84f07732758c7274ad8c3fde5d7393afaaaf3408ec423e0b2381437f253f46afd88d5daa1ff56d992aa6ac0a300345f2134bb37d490b29ec9bfa52e753e6d15b14aa7b8022b0a638d4810114a372645931e206e46b0595850203010001",
    "3076301006072a8648ce3d020106052b8104002203620004d0a7d43e812728693409fcd36b122ee0198424910a026acf3bfdfd266c2d29cc785b058d53b186dc455f822600388f5be0b8abbe3df64c0219a693eab442a0c566380e74b5c3e10c9f1c0f5af09f7861af65c5d6e20d50ab061ade57ee66deb7",
  ],
} as const;

export const reviewed = (hash: string): boolean => PHALA.reviewedGateway.some((h) => hash === h);
