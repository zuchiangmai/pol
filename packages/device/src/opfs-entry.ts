function isOpfsBusyRemoveError(err: unknown): boolean {
  if (err !== null && typeof err === "object" && "name" in err) {
    const name = String(err.name);
    if (name === "NoModificationAllowedError" || name === "InvalidStateError") return true;
  }
  return err instanceof Error && /NoModificationAllowedError|InvalidStateError|access handle/i.test(err.message);
}

const REMOVE_RETRY_DELAYS_MS = [2, 4, 8, 16] as const;

export async function removeEntryWithRetry(
  dir: { removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> },
  name: string,
  options?: { recursive?: boolean },
): Promise<void> {
  for (let attempt = 0; attempt <= REMOVE_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await dir.removeEntry(name, options);
      return;
    } catch (err) {
      const delay = REMOVE_RETRY_DELAYS_MS[attempt];
      if (!isOpfsBusyRemoveError(err) || delay === undefined) throw err;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}
