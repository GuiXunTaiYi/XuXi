import { describe, it, expect } from '@ohos/hypium';
import { renewalSequence } from '../main/ets/core/cycle';
import { periodToUtcRange, zonedTimeToEpochMs } from '../main/ets/core/timezone';
import { convertTotals } from '../main/ets/core/money';
import { parseBackup, serializeBackup } from '../main/ets/core/backup';
import { reconcileReminders, planReminders } from '../main/ets/core/reminders';
import { BackupBundle, FxRate, MoneyAmount, Subscription, SubscriptionTerm } from '../main/ets/core/types';
import { buildWidgetSnapshot, isSnapshotStale } from '../main/ets/core/widget';
import { summarizeMonthPayments } from '../main/ets/core/payments';
import { buildMockUsage } from '../main/ets/core/mockUsage';
import { summarizeWeeklyUsage, weeklyQuotaStatus } from '../main/ets/core/usage';

const NOW = '2026-11-25T08:00:00.000Z';
const SUB: Subscription = {
  id: 'sub-1', name: '示例订阅', category: 'chat', status: 'active', billingZone: 'America/Los_Angeles',
  anchorDay: 30, monthEndPolicy: 'clamp_to_month_end', nextRenewalLocalDate: '2026-11-30',
  cancelByLocalDate: '2026-11-30', decisionState: 'undecided', autoRenew: true,
  remindOffsetsDays: [1, 1], notes: '', createdAtUtc: '2026-01-01T00:00:00Z', updatedAtUtc: NOW
};
const TERM: SubscriptionTerm = {
  id: 'term-1', subscriptionId: 'sub-1', effectiveFromLocalDate: '2026-01-01', amountMinor: 2000,
  currency: 'USD', cycleUnit: 'month', cycleInterval: 1
};

export default function localUnitTest() {
  describe('SubPulseCore', () => {
    it('monthEndAnchorRecoversAfterFebruary', 0, () => {
      const dates = renewalSequence('2028-01-31', {
        anchorDay: 31, monthEndPolicy: 'clamp_to_month_end', cycleUnit: 'month', cycleInterval: 1
      }, 2);
      expect(dates.join(',')).assertEqual('2028-02-29,2028-03-31');
    });

    it('halfHourAndDSTBoundaries', 0, () => {
      expect(periodToUtcRange('2026-11-15', '2026-12-15', 'Asia/Kolkata').startUtc)
        .assertEqual('2026-11-14T18:30:00.000Z');
      expect(periodToUtcRange('2026-03-01', '2026-04-01', 'America/Los_Angeles').endUtc)
        .assertEqual('2026-04-01T07:00:00.000Z');
      expect(new Date(zonedTimeToEpochMs('2026-11-01', 90, 'America/Los_Angeles')).toISOString())
        .assertEqual('2026-11-01T08:30:00.000Z');
    });

    it('missingFxLeavesOriginalCurrency', 0, () => {
      const amounts: MoneyAmount[] = [{ currency: 'USD', amountMinor: 2000 }, { currency: 'EUR', amountMinor: 1500 }];
      const rates: FxRate[] = [{ baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.25',
        effectiveDate: '2026-01-01', source: 'manual' }];
      const result = convertTotals(amounts, 'CNY', rates);
      expect(result.complete).assertFalse();
      expect(result.convertedMinor).assertNull();
      expect(result.partialConvertedMinor).assertEqual(14500);
      expect(result.unconvertedTotals[0].amountMinor).assertEqual(1500);
    });

    it('desiredPlanDeduplicatesAndCancels', 0, () => {
      const desired = planReminders([SUB], { nowUtc: NOW, displayZone: 'Asia/Shanghai' });
      expect(desired.length).assertEqual(1);
      expect(desired[0].targetKind).assertEqual('cancel_by');
      expect(reconcileReminders(desired, [], NOW)[0].status).assertEqual('canceled');
    });

    it('emptyPaymentsRemainEmpty', 0, () => {
      expect(summarizeMonthPayments({ payments: [], monthOf: '2026-11-25', displayCurrency: 'USD', fxRates: [] }).count)
        .assertEqual(0);
    });

    it('weeklyUsageIncludesKimiAndFlagsExpiredCodexQuota', 0, () => {
      const now = Date.parse(NOW);
      const mock = buildMockUsage('unpriced', now);
      const weekly = summarizeWeeklyUsage(mock.items, now);
      expect(weekly.map((row) => row.provider).join(',')).assertEqual('Claude,Codex,Kimi Code');
      expect(weekly[2].knownCostMicroUsd).assertEqual(5200000);
      expect(weekly[2].unpricedCount).assertEqual(1);
      expect(weeklyQuotaStatus(mock.codexWeeklyQuota, now)).assertEqual('fresh');
      expect(weeklyQuotaStatus(mock.codexWeeklyQuota, now + 31 * 3600000)).assertEqual('stale');
      const stalled = buildMockUsage('stalled', now);
      expect(summarizeWeeklyUsage(stalled.items, now)[1].itemCount).assertEqual(0);
      expect(weeklyQuotaStatus(stalled.codexWeeklyQuota, now)).assertEqual('reset');
    });

    it('widgetKeepsAbsoluteDateAndBecomesStale', 0, () => {
      const snap = buildWidgetSnapshot({ subscriptions: [SUB], terms: [TERM], fxRates: [], displayCurrency: 'USD',
        displayZone: 'Asia/Shanghai', nowUtc: NOW });
      expect(snap.nextDueLocalDate).assertEqual('2026-11-30');
      expect(snap.asOfUtc).assertEqual(NOW);
      expect(isSnapshotStale(snap, Date.parse(NOW) + 7 * 3600000)).assertTrue();
    });

    it('backupDropsEncodedCredentialFromNotes', 0, () => {
      const secret = 'exampleCredentialOnlyForTest';
      const original: BackupBundle = {
        schemaVersion: 1, exportedAtUtc: NOW, displayCurrency: 'USD', displayZone: 'UTC',
        subscriptions: [SUB], terms: [TERM], fxRates: []
      };
      const wire = JSON.stringify(original).replace('"notes":""',
        '"notes":"https://example.com/?access%5Ftoken=' + secret + '"');
      const next = parseBackup(wire);
      expect(next.scrubbedRecords).assertEqual(1);
      expect(serializeBackup(next.bundle).includes(secret)).assertFalse();
      expect(next.bundle.payments?.length).assertEqual(0);
    });
  });
}
