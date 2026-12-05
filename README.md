# @elanzia/logistics

Logistics and returns rules shared by the three Elanzia backends (admin, vendor portal,
storefront). Pure functions and types, no database: every backend calls these for every check, so
a button hidden in one app is never the only thing stopping an action.

- **Lifecycles:** allowed status moves for shipments, returns and insurance claims
  (`canMoveShipment`, `canCancelShipment`, `isDispatched`, `canMoveReturn`, `canMoveClaim`, …).
- **Dispatch gates:** `dispatchGates` checks balance paid, revised amount accepted, packing video,
  e-way bill above the threshold, and hallmarks on every line.
- **Time windows:** discrepancy window after delivery, unboxing and verification deadlines,
  stuck shipments.
- **Returns:** return reasons, which need an unboxing video, and `verificationResult`, which
  compares what should come back (pieces, gross/net weight, hallmark ID, stones, condition) with
  what arrived.
- **Carriers:** the `CarrierAdapter` interface (booking, labels, tracking, serviceability).
  Each carrier account picks its adapter, so a new courier is a new adapter here. Only
  `simulatedAdapter` exists today.
- **Settings:** defaults, bounds and validation for the admin-editable logistics settings.

## Releasing a change

```sh
npm install
npm test
npm pack                      # builds dist/ and writes elanzia-logistics-<version>.tgz
cp elanzia-logistics-*.tgz ../../{admin-portal-backend,vendor-portal-backend,customer-storefront-backend}/vendor/
# then in each backend: npm install ./vendor/elanzia-logistics-<version>.tgz
```

Vercel builds each backend alone and can't see `packages/`, so every backend uses the vendored
`.tgz`. Bump `version` in package.json for each release so the lockfiles pick up the change.
