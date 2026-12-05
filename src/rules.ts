// The rules of logistics and returns, as pure functions. The backends call these for every check,
// so a button hidden in one app is never the only thing stopping an action.

import {
  type BatchBalance,
  type ClaimStatus,
  DEFAULT_SETTINGS,
  type LogisticsSettings,
  type ReturnStatus,
  SELF_ARRANGED_MODES,
  SETTING_BOUNDS,
  type ShipmentLine,
  type ShipmentStatus,
} from './types.js';

const HOUR = 3_600_000;

// ---- Lifecycles ----

const SHIPMENT_NEXT: Record<ShipmentStatus, readonly ShipmentStatus[]> = {
  DRAFT: ['BLOCKED', 'BOOKED', 'CANCELLED', 'PICKED_UP'],
  BLOCKED: ['DRAFT', 'BOOKED', 'CANCELLED', 'PICKED_UP'],
  // A carrier may skip the pickup scan and report a later status first; the parcel is dispatched then.
  BOOKED: ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'UNDELIVERED', 'RETURNED_TO_ORIGIN', 'LOST', 'BLOCKED', 'CANCELLED', 'DRAFT'],
  PICKED_UP: ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'UNDELIVERED', 'RETURNED_TO_ORIGIN', 'LOST'],
  IN_TRANSIT: ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'UNDELIVERED', 'RETURNED_TO_ORIGIN', 'LOST'],
  OUT_FOR_DELIVERY: ['IN_TRANSIT', 'DELIVERED', 'UNDELIVERED', 'RETURNED_TO_ORIGIN', 'LOST'],
  UNDELIVERED: ['OUT_FOR_DELIVERY', 'IN_TRANSIT', 'DELIVERED', 'RETURNED_TO_ORIGIN', 'LOST'],
  DELIVERED: [],
  RETURNED_TO_ORIGIN: [],
  LOST: ['DELIVERED'],
  CANCELLED: [],
};

/** Whether a shipment may move from one status to another. Repeating a status is allowed only in transit. */
export const canMoveShipment = (from: ShipmentStatus, to: ShipmentStatus): boolean => SHIPMENT_NEXT[from].includes(to);

/** A shipment can be cancelled only before the carrier has it. */
export const canCancelShipment = (s: ShipmentStatus) => s === 'DRAFT' || s === 'BLOCKED' || s === 'BOOKED';

/** Has the carrier (or the seller, self-arranged) taken the parcel? */
export const isDispatched = (s: ShipmentStatus) =>
  s === 'PICKED_UP' || s === 'IN_TRANSIT' || s === 'OUT_FOR_DELIVERY' || s === 'DELIVERED' || s === 'UNDELIVERED' || s === 'RETURNED_TO_ORIGIN' || s === 'LOST';

/** A shipment that will never move again. */
export const isShipmentFinal = (s: ShipmentStatus) => s === 'DELIVERED' || s === 'RETURNED_TO_ORIGIN' || s === 'CANCELLED';

/** Carrier trouble an admin may override by forcing delivery. */
export const carrierFailed = (s: ShipmentStatus) => s === 'UNDELIVERED' || s === 'LOST';

const RETURN_NEXT: Record<ReturnStatus, readonly ReturnStatus[]> = {
  OPEN: ['IN_TRANSIT', 'REFUSED', 'DISPUTED', 'CLOSED'],
  IN_TRANSIT: ['RECEIVED', 'DISPUTED'],
  RECEIVED: ['VERIFIED', 'DISPUTED'],
  VERIFIED: ['CLOSED', 'DISPUTED'],
  DISPUTED: ['CLOSED'],
  REFUSED: [],
  CLOSED: ['RECEIVED'],
};
export const canMoveReturn = (from: ReturnStatus, to: ReturnStatus) => RETURN_NEXT[from].includes(to);

const CLAIM_NEXT: Record<ClaimStatus, readonly ClaimStatus[]> = {
  DRAFT: ['FILED'],
  FILED: ['WITH_CARRIER', 'SETTLED', 'REJECTED'],
  WITH_CARRIER: ['SETTLED', 'REJECTED'],
  SETTLED: [],
  REJECTED: [],
};
export const canMoveClaim = (from: ClaimStatus, to: ClaimStatus) => CLAIM_NEXT[from].includes(to);

// ---- Dispatch gates ----

export const GATE_KEYS = ['BALANCE', 'REVISED_AMOUNT', 'PACKING_VIDEO', 'EWAY_BILL', 'HALLMARKS'] as const;
export type GateKey = (typeof GATE_KEYS)[number];

export interface Gate {
  key: GateKey;
  open: boolean;
  /** Why it's shut, in words both sides can read. */
  why?: string;
}

export interface GateInput {
  valuePaise: number;
  balance: BatchBalance;
  revisedAmountPending: boolean;
  hasPackingVideo: boolean;
  ewayBillNo: string | null;
  lines: Pick<ShipmentLine, 'quantity' | 'hallmarkIds' | 'certificateNos'>[];
}

export const ewayBillRequired = (valuePaise: number, s: LogisticsSettings) => valuePaise >= s.ewayBillThresholdPaise;

/** Every line carries a hallmark or certificate number for each piece. */
export const hallmarksComplete = (lines: GateInput['lines']) =>
  lines.length > 0 && lines.every((l) => l.hallmarkIds.length + l.certificateNos.length >= 1);

/**
 * The five dispatch gates. A shipment is booked only when all are open. A missing seller invoice is
 * deliberately not a gate: paperwork never holds goods.
 */
export function dispatchGates(input: GateInput, s: LogisticsSettings): Gate[] {
  const balanceOk = input.balance.status !== 'DUE' || input.balance.amountPaise === 0;
  const ewayNeeded = ewayBillRequired(input.valuePaise, s);
  return [
    { key: 'BALANCE', open: balanceOk, ...(balanceOk ? {} : { why: 'The buyer hasn’t paid this batch’s balance yet.' }) },
    {
      key: 'REVISED_AMOUNT',
      open: !input.revisedAmountPending,
      ...(input.revisedAmountPending ? { why: 'The buyer hasn’t approved the revised amount yet.' } : {}),
    },
    { key: 'PACKING_VIDEO', open: input.hasPackingVideo, ...(input.hasPackingVideo ? {} : { why: 'Record the packing video.' }) },
    {
      key: 'EWAY_BILL',
      open: !ewayNeeded || !!input.ewayBillNo,
      ...(!ewayNeeded || input.ewayBillNo ? {} : { why: 'This batch needs an e-way bill number.' }),
    },
    {
      key: 'HALLMARKS',
      open: hallmarksComplete(input.lines),
      ...(hallmarksComplete(input.lines) ? {} : { why: 'Enter the hallmark or certificate numbers for every line.' }),
    },
  ];
}

export const gatesOpen = (gates: Gate[]) => gates.every((g) => g.open);

/** The insured value: the batch's taxable value unless the seller raised it. It is never lowered. */
export function insuredValue(valuePaise: number, requested?: number | null): number {
  return requested != null && requested > valuePaise ? Math.round(requested) : valuePaise;
}

// ---- Self-arranged shipping ----

/**
 * Whether the seller may ask for an alternative to the carrier now. `blocked`: the booking failed.
 * Under ON_REQUEST_WITH_APPROVAL they may ask on other grounds too, before the carrier has it.
 */
export function canRequestAlternative(mode: LogisticsSettings['selfArrangedMode'], status: ShipmentStatus): boolean {
  if (mode === 'SELF_ARRANGED_OFF') return false;
  if (status === 'BLOCKED') return true;
  return mode === 'ON_REQUEST_WITH_APPROVAL' && (status === 'DRAFT' || status === 'BOOKED');
}

// ---- Time ----

export const windowEndsAt = (deliveredAt: Date, s: LogisticsSettings) => new Date(deliveredAt.getTime() + s.discrepancyWindowHours * HOUR);
export const unboxingDueAt = (deliveredAt: Date, s: LogisticsSettings) => new Date(deliveredAt.getTime() + s.unboxingHours * HOUR);
export const verifyDueAt = (receivedAt: Date, s: LogisticsSettings) => new Date(receivedAt.getTime() + s.verifyHours * HOUR);
/** No carrier update since `lastEventAt` for the stuck limit, on a shipment still on its way. */
export const isStuck = (status: ShipmentStatus, lastEventAt: Date, now: Date, s: LogisticsSettings) =>
  (status === 'BOOKED' || status === 'PICKED_UP' || status === 'IN_TRANSIT' || status === 'OUT_FOR_DELIVERY' || status === 'UNDELIVERED') &&
  now.getTime() - lastEventAt.getTime() >= s.stuckHours * HOUR;

/** Whether the buyer's check window is open (they can report a problem or start a return). */
export const inWindow = (deliveredAt: Date | null, now: Date, s: LogisticsSettings) => !!deliveredAt && now < windowEndsAt(deliveredAt, s);

// ---- Returns ----

export const RETURN_REASONS = ['SHORT_SHIPMENT', 'WRONG_PIECE', 'TRANSIT_DAMAGE', 'QUALITY', 'CERTIFICATE', 'NOT_AS_DESCRIBED'] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

/** Reasons that only the unboxing video can prove. Quality and certificate complaints don't need it. */
export const needsUnboxing = (reason: ReturnReason) => reason === 'SHORT_SHIPMENT' || reason === 'WRONG_PIECE' || reason === 'TRANSIT_DAMAGE';

export const VERIFY_CHECKS = ['PIECE_COUNT', 'GROSS_WEIGHT', 'NET_WEIGHT', 'HALLMARK_ID', 'STONES_INTACT', 'CONDITION'] as const;
export type VerifyCheck = (typeof VERIFY_CHECKS)[number];

/** What the seller should find in the returned parcel, worked out from the dispatch record. */
export interface ExpectedReturn {
  pieces: number;
  grossGrams: number;
  netGrams: number;
  /** The hallmark or certificate numbers sent on the returned lines. */
  ids: string[];
  hasStones: boolean;
}

/** What the seller found. */
export interface FoundReturn {
  pieces: number;
  grossGrams: number;
  netGrams: number;
  ids: string[];
  stonesIntact: boolean;
  /** As sent, or the seller describes damage. */
  conditionAsSent: boolean;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The expected contents of a return: the returned share of each line's dispatch record. */
export function expectedReturn(lines: ShipmentLine[], returned: { lineIndex: number; quantity: number }[]): ExpectedReturn {
  let pieces = 0;
  let gross = 0;
  let net = 0;
  const ids: string[] = [];
  let hasStones = false;
  for (const r of returned) {
    const line = lines.find((l) => l.lineIndex === r.lineIndex);
    if (!line || r.quantity <= 0) continue;
    const share = Math.min(r.quantity, line.quantity) / line.quantity;
    pieces += Math.min(r.quantity, line.quantity);
    gross += line.grossGrams * share;
    net += line.netGrams * share;
    ids.push(...line.hallmarkIds, ...line.certificateNos);
    hasStones ||= line.hasStones;
  }
  return { pieces, grossGrams: round3(gross), netGrams: round3(net), ids, hasStones };
}

export interface CheckResult {
  key: VerifyCheck;
  expected: string;
  found: string;
  match: boolean;
}

const norm = (id: string) => id.trim().toUpperCase();

/** The six checks, compared. Weights may differ by the tolerance per piece. */
export function verificationResult(expected: ExpectedReturn, found: FoundReturn, s: LogisticsSettings): CheckResult[] {
  const tolerance = s.weightToleranceGrams * Math.max(1, expected.pieces);
  const sent = new Set(expected.ids.map(norm));
  const foundIds = [...new Set(found.ids.map(norm).filter(Boolean))];
  const needIds = Math.min(expected.pieces, sent.size);
  const idsMatch = sent.size === 0 ? foundIds.length === 0 : foundIds.length >= needIds && foundIds.every((id) => sent.has(id));
  return [
    { key: 'PIECE_COUNT', expected: String(expected.pieces), found: String(found.pieces), match: found.pieces === expected.pieces },
    { key: 'GROSS_WEIGHT', expected: `${expected.grossGrams}`, found: `${found.grossGrams}`, match: Math.abs(found.grossGrams - expected.grossGrams) <= tolerance + 1e-9 },
    { key: 'NET_WEIGHT', expected: `${expected.netGrams}`, found: `${found.netGrams}`, match: Math.abs(found.netGrams - expected.netGrams) <= tolerance + 1e-9 },
    { key: 'HALLMARK_ID', expected: [...sent].join(', '), found: foundIds.join(', '), match: idsMatch },
    { key: 'STONES_INTACT', expected: expected.hasStones ? 'intact' : 'no stones', found: found.stonesIntact ? 'intact' : 'not intact', match: !expected.hasStones || found.stonesIntact },
    { key: 'CONDITION', expected: 'as sent', found: found.conditionAsSent ? 'as sent' : 'damaged', match: found.conditionAsSent },
  ];
}

export const allMatch = (checks: CheckResult[]) => checks.every((c) => c.match);

// ---- Settings ----

/** The stored settings, with defaults for anything missing. */
export function settingsOf(row: Partial<LogisticsSettings> | null | undefined): LogisticsSettings {
  return { ...DEFAULT_SETTINGS, ...(row ?? {}) };
}

/** The first problem with a settings change, or null. Each bound is named in the message. */
export function settingsProblem(change: Partial<LogisticsSettings>): string | null {
  for (const [key, value] of Object.entries(change)) {
    if (key === 'selfArrangedMode') {
      if (!(SELF_ARRANGED_MODES as readonly string[]).includes(String(value))) return `selfArrangedMode must be one of ${SELF_ARRANGED_MODES.join(', ')}.`;
      continue;
    }
    const bounds = SETTING_BOUNDS[key as keyof typeof SETTING_BOUNDS];
    if (!bounds) return `${key} isn’t a logistics setting.`;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < bounds[0] || value > bounds[1]) {
      return `${key} must be between ${bounds[0]} and ${bounds[1]}.`;
    }
    if (key !== 'weightToleranceGrams' && !Number.isInteger(value)) return `${key} must be a whole number.`;
  }
  return null;
}
