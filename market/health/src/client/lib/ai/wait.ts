export const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function within<T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, no) => {
        timer = setTimeout(() => no(late()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
