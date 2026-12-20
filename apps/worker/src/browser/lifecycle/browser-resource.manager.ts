export interface BrowserResourceLimits {
  maxActiveBrowsers: number;
  maxPagesPerJob: number;
  maxJobDurationMs: number;
}

export class BrowserResourceManager {
  private activeBrowsers = 0;

  constructor(private readonly limits: BrowserResourceLimits) {}

  get activeCount(): number {
    return this.activeBrowsers;
  }

  get maxConcurrency(): number {
    return this.limits.maxActiveBrowsers;
  }

  acquireSlot(): boolean {
    if (this.activeBrowsers >= this.limits.maxActiveBrowsers) {
      return false;
    }
    this.activeBrowsers += 1;
    return true;
  }

  async waitForSlot(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.acquireSlot()) {
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out waiting for browser concurrency slot (max=${this.limits.maxActiveBrowsers}).`,
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  releaseSlot(): void {
    this.activeBrowsers = Math.max(0, this.activeBrowsers - 1);
  }

  getMemorySnapshotMb(): { rssMb: number; heapUsedMb: number } {
    const mem = process.memoryUsage();
    return {
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    };
  }
}
