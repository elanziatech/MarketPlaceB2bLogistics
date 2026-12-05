import { describe, expect, it } from 'vitest';
import { adapterFor, anyServes, type CarrierAccountRow, simulatedAdapter } from './carrier.js';
import {
  allMatch,
  canCancelShipment,
  canMoveReturn,
  canMoveShipment,
  canRequestAlternative,
  dispatchGates,
  expectedReturn,
  gatesOpen,
  inWindow,
  insuredValue,
  isStuck,
  needsUnboxing,
  settingsOf,
  settingsProblem,
  verificationResult,
  windowEndsAt,
} from './rules.js';
import { DEFAULT_SETTINGS, type ShipmentLine } from './types.js';

const s = DEFAULT_SETTINGS;
const H = 3_600_000;

const gateInput = {
  valuePaise: 100_000,
  balance: { amountPaise: 50_000, status: 'PAID' as const },
  revisedAmountPending: false,
  hasPackingVideo: true,
  ewayBillNo: null,
  lines: [{ quantity: 2, hallmarkIds: ['AB12CD'], certificateNos: [] }],
};

describe('dispatch gates', () => {
  it('opens when all five are met', () => {
    expect(gatesOpen(dispatchGates(gateInput, s))).toBe(true);
  });
  it('holds an unpaid balance, a pending revision, a missing video, a missing e-way bill and missing hallmarks', () => {
    const gates = dispatchGates(
      { ...gateInput, valuePaise: s.ewayBillThresholdPaise, balance: { amountPaise: 10, status: 'DUE' }, revisedAmountPending: true, hasPackingVideo: false, lines: [{ quantity: 1, hallmarkIds: [], certificateNos: [] }] },
      s,
    );
    expect(gates.filter((g) => !g.open).map((g) => g.key)).toEqual(['BALANCE', 'REVISED_AMOUNT', 'PACKING_VIDEO', 'EWAY_BILL', 'HALLMARKS']);
    expect(gates.every((g) => g.open || g.why)).toBe(true);
  });
  it('lets a zero balance through even while due, and waived or direct balances', () => {
    expect(dispatchGates({ ...gateInput, balance: { amountPaise: 0, status: 'DUE' } }, s)[0]?.open).toBe(true);
    expect(dispatchGates({ ...gateInput, balance: { amountPaise: 5, status: 'WAIVED' } }, s)[0]?.open).toBe(true);
    expect(dispatchGates({ ...gateInput, balance: { amountPaise: 5, status: 'DIRECT' } }, s)[0]?.open).toBe(true);
  });
  it('needs an e-way bill only at or over the threshold, which settings can move', () => {
    expect(dispatchGates({ ...gateInput, valuePaise: 10 }, { ...s, ewayBillThresholdPaise: 10 })[3]?.open).toBe(false);
    expect(dispatchGates({ ...gateInput, valuePaise: 10, ewayBillNo: '123412341234' }, { ...s, ewayBillThresholdPaise: 10 })[3]?.open).toBe(true);
  });
});

describe('lifecycles', () => {
  it('cancels only before pickup', () => {
    expect(canCancelShipment('BOOKED')).toBe(true);
    expect(canCancelShipment('PICKED_UP')).toBe(false);
  });
  it('never moves a delivered or cancelled shipment', () => {
    expect(canMoveShipment('DELIVERED', 'LOST')).toBe(false);
    expect(canMoveShipment('CANCELLED', 'BOOKED')).toBe(false);
    expect(canMoveShipment('IN_TRANSIT', 'DELIVERED')).toBe(true);
    expect(canMoveShipment('BOOKED', 'DELIVERED')).toBe(true);
    expect(canMoveShipment('DRAFT', 'DELIVERED')).toBe(false);
  });
  it('lets a closed return be reopened to received only', () => {
    expect(canMoveReturn('CLOSED', 'RECEIVED')).toBe(true);
    expect(canMoveReturn('REFUSED', 'OPEN')).toBe(false);
  });
});

describe('insurance and alternatives', () => {
  it('never lowers the insured value', () => {
    expect(insuredValue(1000, 500)).toBe(1000);
    expect(insuredValue(1000, 1500)).toBe(1500);
    expect(insuredValue(1000)).toBe(1000);
  });
  it('allows an alternative only per the mode', () => {
    expect(canRequestAlternative('SELF_ARRANGED_OFF', 'BLOCKED')).toBe(false);
    expect(canRequestAlternative('ON_UNSERVICEABLE_ONLY', 'BLOCKED')).toBe(true);
    expect(canRequestAlternative('ON_UNSERVICEABLE_ONLY', 'DRAFT')).toBe(false);
    expect(canRequestAlternative('ON_REQUEST_WITH_APPROVAL', 'DRAFT')).toBe(true);
    expect(canRequestAlternative('ON_REQUEST_WITH_APPROVAL', 'PICKED_UP')).toBe(false);
  });
});

describe('time', () => {
  const delivered = new Date('2026-12-01T10:00:00Z');
  it('closes the window after the configured hours', () => {
    expect(windowEndsAt(delivered, s).toISOString()).toBe('2026-12-04T10:00:00.000Z');
    expect(inWindow(delivered, new Date(delivered.getTime() + 71 * H), s)).toBe(true);
    expect(inWindow(delivered, new Date(delivered.getTime() + 72 * H), s)).toBe(false);
    expect(inWindow(delivered, new Date(delivered.getTime() + 30 * H), { ...s, discrepancyWindowHours: 24 })).toBe(false);
  });
  it('calls a shipment stuck only on its way', () => {
    const last = new Date(0);
    expect(isStuck('IN_TRANSIT', last, new Date(48 * H), s)).toBe(true);
    expect(isStuck('IN_TRANSIT', last, new Date(47 * H), s)).toBe(false);
    expect(isStuck('DELIVERED', last, new Date(100 * H), s)).toBe(false);
  });
});

describe('returns', () => {
  const lines: ShipmentLine[] = [
    { lineIndex: 0, productId: 'p1', name: 'Ring', sku: 'R1', quantity: 4, grossGrams: 20, netGrams: 18, hallmarkIds: ['A1', 'A2', 'A3', 'A4'], certificateNos: [], hasStones: true },
    { lineIndex: 1, productId: 'p2', name: 'Chain', sku: 'C1', quantity: 1, grossGrams: 10, netGrams: 10, hallmarkIds: ['B1'], certificateNos: [], hasStones: false },
  ];
  it('needs the unboxing video only for short, wrong or damaged', () => {
    expect(needsUnboxing('SHORT_SHIPMENT')).toBe(true);
    expect(needsUnboxing('QUALITY')).toBe(false);
  });
  it('expects the returned share of each line', () => {
    expect(expectedReturn(lines, [{ lineIndex: 0, quantity: 2 }])).toEqual({ pieces: 2, grossGrams: 10, netGrams: 9, ids: ['A1', 'A2', 'A3', 'A4'], hasStones: true });
  });
  it('matches within the weight tolerance and flags any difference', () => {
    const expected = expectedReturn(lines, [{ lineIndex: 0, quantity: 2 }]);
    const found = { pieces: 2, grossGrams: 10.08, netGrams: 8.95, ids: ['a1', 'A3'], stonesIntact: true, conditionAsSent: true };
    expect(allMatch(verificationResult(expected, found, s))).toBe(true);
    const short = verificationResult(expected, { ...found, netGrams: 8.8 }, s);
    expect(short.find((c) => !c.match)?.key).toBe('NET_WEIGHT');
    expect(verificationResult(expected, { ...found, ids: ['ZZ', 'A1'] }, s).find((c) => !c.match)?.key).toBe('HALLMARK_ID');
    expect(verificationResult(expected, { ...found, stonesIntact: false }, s).find((c) => !c.match)?.key).toBe('STONES_INTACT');
  });
});

describe('settings', () => {
  it('fills defaults and checks bounds', () => {
    expect(settingsOf({ stuckHours: 24 }).discrepancyWindowHours).toBe(72);
    expect(settingsProblem({ discrepancyWindowHours: 1 })).toMatch(/between 24 and 240/);
    expect(settingsProblem({ selfArrangedMode: 'NOPE' as never })).toMatch(/selfArrangedMode/);
    expect(settingsProblem({ verifyHours: 36, weightToleranceGrams: 0.1 })).toBeNull();
  });
});

describe('simulated carrier', () => {
  const account: CarrierAccountRow = { id: 'c1', adapter: 'simulated', active: true, insuranceLimitPaise: 1_000_000, config: { unserviceablePrefixes: ['99'] } };
  const req = {
    shipmentCode: 'SHP-1',
    from: { pincode: '400001', city: 'Mumbai', state: 'Maharashtra' },
    to: { pincode: '110001', city: 'Delhi', state: 'Delhi' },
    insuredValuePaise: 500_000,
    pieces: 1,
    grossGrams: 5,
  };
  it('books, and refuses unserviceable pincodes and values over the limit', () => {
    expect(simulatedAdapter.bookPickup(account, req)).toMatchObject({ ok: true });
    expect(simulatedAdapter.bookPickup(account, { ...req, to: { ...req.to, pincode: '990001' } })).toMatchObject({ ok: false, reason: 'UNSERVICEABLE' });
    expect(simulatedAdapter.bookPickup(account, { ...req, insuredValuePaise: 2_000_000 })).toMatchObject({ ok: false, reason: 'OVER_INSURANCE_LIMIT' });
  });
  it('maps its codes and parses webhooks', () => {
    expect(simulatedAdapter.mapStatus('DLVD')).toBe('DELIVERED');
    expect(simulatedAdapter.mapStatus('NOTE')).toBeNull();
    expect(simulatedAdapter.parseWebhook({ events: [{ awb: 'EL1', code: 'PICKED', at: '2026-12-01T00:00:00Z' }, { bad: 1 }] })).toHaveLength(1);
    expect(adapterFor({ adapter: 'nope' })).toBeNull();
    expect(anyServes([account], '990001')).toBe(false);
    expect(anyServes([account], '560001')).toBe(true);
  });
});
