// The vocabulary of logistics and returns (M17). Every backend reads these, so a status means the
// same thing on all three sides. No carrier is named anywhere: a carrier is a CarrierAccount row
// plus an adapter (carrier.ts).

/** Where a shipment is. DRAFT and BLOCKED come before booking; the last four are the ends. */
export const SHIPMENT_STATUSES = [
  'DRAFT',
  'BLOCKED',
  'BOOKED',
  'PICKED_UP',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'UNDELIVERED',
  'RETURNED_TO_ORIGIN',
  'LOST',
  'CANCELLED',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

/** The eight statuses a carrier's own codes are mapped onto. Users only ever see these. */
export const TRACKING_STATUSES = [
  'BOOKED',
  'PICKED_UP',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'UNDELIVERED',
  'RETURNED_TO_ORIGIN',
  'LOST',
] as const satisfies readonly ShipmentStatus[];
export type TrackingStatus = (typeof TRACKING_STATUSES)[number];

export type ShipmentDirection = 'OUTBOUND' | 'RETURN';
/** How a shipment travels. Sellers never choose this: SELF_ARRANGED only follows an approved alternative request. */
export type ShipmentMode = 'CARRIER' | 'SELF_ARRANGED';

/** Why a booking couldn't go ahead. */
export const BLOCKED_REASONS = ['UNSERVICEABLE', 'OVER_INSURANCE_LIMIT', 'PICKUP_FAILED', 'NO_CARRIER'] as const;
export type BlockedReason = (typeof BLOCKED_REASONS)[number];

export const RETURN_STATUSES = ['OPEN', 'IN_TRANSIT', 'RECEIVED', 'VERIFIED', 'CLOSED', 'DISPUTED', 'REFUSED'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const CLAIM_STATUSES = ['DRAFT', 'FILED', 'WITH_CARRIER', 'SETTLED', 'REJECTED'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const EXCEPTION_KINDS = ['STUCK', 'PICKUP_FAILED', 'UNDELIVERED', 'RETURNED_TO_ORIGIN', 'LOST', 'ALTERNATIVE_REQUEST'] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

/** The points at which the seller's money moves (M15 triggers this module produces). */
export const MONEY_TRIGGERS = ['DISPATCHED', 'DELIVERED', 'REFUND_RELEASE'] as const;
export type MoneyTrigger = (typeof MONEY_TRIGGERS)[number];

export const HOLD_REASONS = ['DELIVERY_DISPUTE', 'ORDER_DISPUTE', 'RETURN_OPEN', 'RETURN_DISPUTED'] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

/** Whether sellers can ever ship outside the carrier. Set by a SUPER_ADMIN. */
export const SELF_ARRANGED_MODES = ['SELF_ARRANGED_OFF', 'ON_UNSERVICEABLE_ONLY', 'ON_REQUEST_WITH_APPROVAL'] as const;
export type SelfArrangedMode = (typeof SELF_ARRANGED_MODES)[number];

/** Every time limit and threshold of the module. Admin-editable at runtime; never constants in code. */
export interface LogisticsSettings {
  /** The buyer's check window after delivery. */
  discrepancyWindowHours: number;
  /** How long after delivery the buyer can record the unboxing video. */
  unboxingHours: number;
  /** How long the seller has to check a returned parcel before it's treated as matching. */
  verifyHours: number;
  /** No carrier update for this long raises a stuck-shipment exception. */
  stuckHours: number;
  /** The longest a packing (or unboxing) video may run. */
  videoMaxSeconds: number;
  /** Failed pickups before an exception is raised and the shipment is blocked. */
  pickupFailureLimit: number;
  selfArrangedMode: SelfArrangedMode;
  /** A batch worth this much or more needs an e-way bill number (paise). */
  ewayBillThresholdPaise: number;
  /** How far a returned piece's weight may differ from what was sent and still match (grams). */
  weightToleranceGrams: number;
}

export const DEFAULT_SETTINGS: LogisticsSettings = {
  discrepancyWindowHours: 72,
  unboxingHours: 48,
  verifyHours: 48,
  stuckHours: 48,
  videoMaxSeconds: 300,
  pickupFailureLimit: 3,
  selfArrangedMode: 'ON_UNSERVICEABLE_ONLY',
  ewayBillThresholdPaise: 5_000_000,
  weightToleranceGrams: 0.05,
};

/** The bounds an admin's change must stay within. */
export const SETTING_BOUNDS: Record<Exclude<keyof LogisticsSettings, 'selfArrangedMode'>, [number, number]> = {
  discrepancyWindowHours: [24, 240],
  unboxingHours: [12, 240],
  verifyHours: [12, 240],
  stuckHours: [12, 240],
  videoMaxSeconds: [60, 900],
  pickupFailureLimit: [1, 10],
  ewayBillThresholdPaise: [0, 1_000_000_000],
  weightToleranceGrams: [0, 5],
};

/** One piece-line in a batch, as recorded when the seller marks it ready. */
export interface ShipmentLine {
  /** Index into the order's lines. */
  lineIndex: number;
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  /** Total gross weight of these pieces, grams. */
  grossGrams: number;
  /** Total net (metal) weight, grams. */
  netGrams: number;
  hallmarkIds: string[];
  certificateNos: string[];
  /** Whether the stones were set in the pieces (for the "stones intact" check). */
  hasStones: boolean;
}

export type BalanceStatus = 'DUE' | 'PAID' | 'WAIVED' | 'DIRECT' | 'NONE';

export interface BatchBalance {
  amountPaise: number;
  status: BalanceStatus;
}
