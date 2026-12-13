export class SandboxCapacityError extends Error {
  constructor() {
    super("All cloud computers are busy. This task will retry automatically.");
    this.name = "SandboxCapacityError";
  }
}
