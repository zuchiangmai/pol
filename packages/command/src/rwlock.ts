export class ReadWriteLock {
  private activeReaders = 0;
  private writerActive = false;
  private readonly waitingReaders: Array<() => void> = [];
  private readonly waitingWriters: Array<() => void> = [];
  private readonly drainWaiters: Array<() => void> = [];

  private isIdle(): boolean {
    return this.activeReaders === 0 && !this.writerActive && this.waitingReaders.length === 0 && this.waitingWriters.length === 0;
  }

  private notifyDrainIfIdle(): void {
    if (!this.isIdle() || this.drainWaiters.length === 0) return;
    const waiters = this.drainWaiters.splice(0, this.drainWaiters.length);
    for (const wake of waiters) wake();
  }

  private acquireRead(): Promise<void> {
    if (!this.writerActive && this.waitingWriters.length === 0) {
      this.activeReaders += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waitingReaders.push(resolve);
    });
  }

  private releaseRead(): void {
    this.activeReaders -= 1;
    if (this.activeReaders > 0) return;
    const nextWriter = this.waitingWriters.shift();
    if (nextWriter) {
      this.writerActive = true;
      nextWriter();
      return;
    }
    if (this.waitingReaders.length > 0) {
      const readers = this.waitingReaders.splice(0, this.waitingReaders.length);
      this.activeReaders += readers.length;
      for (const wake of readers) wake();
      return;
    }
    this.notifyDrainIfIdle();
  }

  private acquireWrite(): Promise<void> {
    if (!this.writerActive && this.activeReaders === 0 && this.waitingWriters.length === 0) {
      this.writerActive = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waitingWriters.push(resolve);
    });
  }

  private releaseWrite(): void {
    this.writerActive = false;
    const nextWriter = this.waitingWriters.shift();
    if (nextWriter) {
      this.writerActive = true;
      nextWriter();
      return;
    }
    if (this.waitingReaders.length > 0) {
      const readers = this.waitingReaders.splice(0, this.waitingReaders.length);
      this.activeReaders += readers.length;
      for (const wake of readers) wake();
      return;
    }
    this.notifyDrainIfIdle();
  }

  async runRead<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireRead();
    try {
      return await fn();
    } finally {
      this.releaseRead();
    }
  }

  async runWrite<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireWrite();
    try {
      return await fn();
    } finally {
      this.releaseWrite();
    }
  }

  get hasPendingWrite(): boolean {
    return this.writerActive || this.waitingWriters.length > 0;
  }

  drain(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }
}
