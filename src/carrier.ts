// The carrier interface. Every carrier call in every backend goes through a CarrierAdapter picked by
// the CarrierAccount row's `adapter`, so adding a carrier is a new adapter here and a new row, never
// a change to the screens or the services. Nothing here names a real carrier.

import type { TrackingStatus } from './types.js';

/** A carrier account as stored (storefront.carrier_accounts). */
export interface CarrierAccountRow {
  id: string;
  adapter: string;
  active: boolean;
  insuranceLimitPaise: number;
  config: unknown;
}

export interface Place {
  pincode: string;
  city: string;
  state: string;
}

export interface BookingRequest {
  shipmentCode: string;
  from: Place;
  to: Place;
  insuredValuePaise: number;
  pieces: number;
  grossGrams: number;
}

export type BookingResult =
  | { ok: true; awb: string; carrierRef: string }
  | { ok: false; reason: 'UNSERVICEABLE' | 'OVER_INSURANCE_LIMIT'; message: string };

export interface Label {
  awb: string;
  shipmentCode: string;
  from: Place;
  to: Place;
  insuredValuePaise: number;
  /** Routing code printed on the label. */
  route: string;
}

/** One status update from the carrier, before mapping. */
export interface CarrierEvent {
  awb: string;
  rawCode: string;
  at: Date;
  location?: string;
}

export interface CarrierAdapter {
  /** Whether the carrier picks up at `from` and delivers to `to` (`to` alone at checkout). */
  serviceable(account: CarrierAccountRow, to: string, from?: string): boolean;
  bookPickup(account: CarrierAccountRow, req: BookingRequest): BookingResult;
  generateLabel(account: CarrierAccountRow, req: BookingRequest, awb: string): Label;
  cancel(account: CarrierAccountRow, awb: string): { ok: boolean };
  /** The events in a webhook body; an empty list when the body isn't one. */
  parseWebhook(body: unknown): CarrierEvent[];
  /** The platform status a raw code means, or null for codes that change nothing (e.g. a scan). */
  mapStatus(rawCode: string): TrackingStatus | 'PICKUP_FAILED' | null;
  /** The raw codes the carrier sends, for the admin simulator and the status reference. */
  readonly codes: readonly string[];
}

// ---- The simulated carrier ----

interface SimulatedConfig {
  /** Pincodes starting with any of these aren't served. */
  unserviceablePrefixes?: string[];
}

const SIMULATED_CODES: Record<string, TrackingStatus | 'PICKUP_FAILED' | null> = {
  MANIFESTED: 'BOOKED',
  PICKUP_FAILED: 'PICKUP_FAILED',
  PICKED: 'PICKED_UP',
  IN_SCAN: 'IN_TRANSIT',
  HUB_OUT: 'IN_TRANSIT',
  OFD: 'OUT_FOR_DELIVERY',
  DLVD: 'DELIVERED',
  UNDL: 'UNDELIVERED',
  RTO_DLVD: 'RETURNED_TO_ORIGIN',
  LOST: 'LOST',
  NOTE: null,
};

const prefixesOf = (account: CarrierAccountRow) => ((account.config as SimulatedConfig | null)?.unserviceablePrefixes ?? []).filter(Boolean);

let awbCounter = 0;

/**
 * Books instantly and is driven by events an admin pushes (or a test). It refuses pincodes matching
 * its configured prefixes and values over the account's insurance limit, like a real carrier would.
 */
export const simulatedAdapter: CarrierAdapter = {
  codes: Object.keys(SIMULATED_CODES),
  serviceable(account, to, from) {
    const bad = prefixesOf(account);
    return ![to, from].some((p) => p && bad.some((prefix) => p.startsWith(prefix)));
  },
  bookPickup(account, req) {
    if (!this.serviceable(account, req.to.pincode, req.from.pincode)) {
      return { ok: false, reason: 'UNSERVICEABLE', message: 'The carrier doesn’t serve one of these pincodes.' };
    }
    if (req.insuredValuePaise > account.insuranceLimitPaise) {
      return { ok: false, reason: 'OVER_INSURANCE_LIMIT', message: 'This batch is worth more than the carrier insures.' };
    }
    awbCounter = (awbCounter + 1) % 1000;
    const awb = `EL${Date.now().toString().slice(-8)}${String(awbCounter).padStart(3, '0')}`;
    return { ok: true, awb, carrierRef: `sim-${req.shipmentCode}` };
  },
  generateLabel(_account, req, awb) {
    return {
      awb,
      shipmentCode: req.shipmentCode,
      from: req.from,
      to: req.to,
      insuredValuePaise: req.insuredValuePaise,
      route: `${req.from.pincode.slice(0, 3)}-${req.to.pincode.slice(0, 3)}`,
    };
  },
  cancel() {
    return { ok: true };
  },
  parseWebhook(body) {
    const events = (body as { events?: unknown } | null)?.events;
    if (!Array.isArray(events)) return [];
    const out: CarrierEvent[] = [];
    for (const e of events) {
      const r = e as Record<string, unknown>;
      if (typeof r.awb !== 'string' || typeof r.code !== 'string') continue;
      const at = typeof r.at === 'string' ? new Date(r.at) : new Date();
      if (Number.isNaN(at.getTime())) continue;
      out.push({ awb: r.awb, rawCode: r.code, at, ...(typeof r.location === 'string' ? { location: r.location } : {}) });
    }
    return out;
  },
  mapStatus(rawCode) {
    return rawCode in SIMULATED_CODES ? (SIMULATED_CODES[rawCode] ?? null) : null;
  },
};

const ADAPTERS: Record<string, CarrierAdapter> = { simulated: simulatedAdapter };

/** The adapter for an account, or null when this build has none for it. */
export const adapterFor = (account: Pick<CarrierAccountRow, 'adapter'>): CarrierAdapter | null => ADAPTERS[account.adapter] ?? null;

/** Whether some active account can deliver to `pincode` (checkout, when self-arranged shipping is off). */
export function anyServes(accounts: CarrierAccountRow[], pincode: string): boolean {
  return accounts.some((a) => a.active && adapterFor(a)?.serviceable(a, pincode) === true);
}
