import { describe, expect, it } from 'vitest';
import vectors from '../../../spec/test-vectors/billing-edge-cases.json';
import {
  buildDecisionQueue,
  convertTotals,
  periodToUtcRange,
  renewalSequence,
  type CycleUnit,
  type DecisionQueueInput,
} from '../src/index';

/** Phase 0 contract: every case in spec/test-vectors/billing-edge-cases.json must pass. */
describe('billing-edge-cases.json', () => {
  describe('renewalAdvanceCases', () => {
    for (const c of vectors.renewalAdvanceCases) {
      it(c.id, () => {
        const rule = {
          anchorDay: c.input.anchorDay,
          cycleUnit: c.input.cycleUnit as CycleUnit,
          cycleInterval: c.input.cycleInterval,
          monthEndPolicy: 'clamp_to_month_end' as const,
        };
        expect(renewalSequence(c.input.startLocalDate, rule, c.input.steps)).toEqual(c.expectedSequence);
      });
    }
  });

  describe('timezonePeriodCases', () => {
    for (const c of vectors.timezonePeriodCases) {
      it(c.id, () => {
        expect(periodToUtcRange(c.input.periodStartLocalDate, c.input.periodEndLocalDate, c.input.billingZone)).toEqual(c.expected);
      });
    }
  });

  describe('fxConversionCases', () => {
    for (const c of vectors.fxConversionCases) {
      it(c.id, () => {
        const r = convertTotals(c.input.items, c.input.targetCurrency, c.input.rates);
        const e = c.expected as Record<string, unknown>;
        expect(r.complete).toBe(e.complete);
        expect(r.missingCurrencies).toEqual(e.missingCurrencies);
        if ('convertedMinor' in e) expect(r.convertedMinor).toBe(e.convertedMinor);
        if ('partialConvertedMinor' in e) {
          expect(r.partialConvertedMinor).toBe(e.partialConvertedMinor);
          // An incomplete conversion must never be presented as the total.
          expect(r.convertedMinor).toBeNull();
        }
        if ('unconvertedTotals' in e) expect(r.unconvertedTotals).toEqual(e.unconvertedTotals);
      });
    }
  });

  describe('decisionQueueCases', () => {
    for (const c of vectors.decisionQueueCases) {
      it(c.id, () => {
        const q = buildDecisionQueue(c.input.subscriptions as DecisionQueueInput[], c.input.todayLocalDate);
        expect(q.map((e) => e.subscriptionId)).toEqual(c.expectedOrder);
        for (const [id, known] of Object.entries(c.expectedCancelByKnown)) {
          expect(q.find((e) => e.subscriptionId === id)?.cancelByKnown).toBe(known);
        }
      });
    }
  });
});
