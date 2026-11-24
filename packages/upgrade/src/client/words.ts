import { domain } from "@pol/locale/words";

type Domain = ReturnType<typeof domain>;
type Say = (...args: Parameters<Domain>) => string;

/** Translation domains used across the upgrade guide screens, injected from the client plugin's apply(). */
export interface UpgradeWords {
  readonly upgrade: Say;
  readonly id: Say;
  readonly kernel: Say;
  readonly os: Say;
  readonly embassy: Say;
  readonly sola: Say;
  readonly model: Say;
}

export function createUpgradeWords(): UpgradeWords {
  return {
    upgrade: domain("pol-upgrade"),
    id: domain("pol-identity"),
    kernel: domain("kernel"),
    os: domain("os"),
    embassy: domain("embassy"),
    sola: domain("sola"),
    model: domain("upgrade"),
  };
}
