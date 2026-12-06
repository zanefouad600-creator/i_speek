/**
 * Lease heartbeat helper. Renews a stage lease on an interval while a
 * worker runs; once renewal fails the lease is considered lost and the
 * conditional stage mutations will refuse to commit the worker's result.
 */
export class LeaseHeartbeat {
  lost = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly renew: () => Promise<boolean>,
    intervalMs: number,
  ) {
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    try {
      if (!(await this.renew())) {
        this.lost = true;
        this.stop();
      }
    } catch {
      this.lost = true;
      this.stop();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
