import { QuotaPeriod } from '../../generated/prisma/enums.js';

/**
 * Returns the UTC start of the accounting period. NONE uses a fixed epoch so
 * non-expiring quotas still have one stable counter row per user/entitlement.
 */
export function getQuotaPeriodStart(period: QuotaPeriod, now: Date): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  switch (period) {
    case QuotaPeriod.DAILY:
      return new Date(Date.UTC(year, month, now.getUTCDate()));
    case QuotaPeriod.MONTHLY:
      return new Date(Date.UTC(year, month, 1));
    case QuotaPeriod.NONE:
      return new Date(Date.UTC(1970, 0, 1));
  }
}
