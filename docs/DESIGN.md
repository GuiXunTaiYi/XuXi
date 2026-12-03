# SubPulse design

Subscriptions, recorded payments, exchange rates, and local preferences live in the app. The web reference and HarmonyOS app share billing vectors under `web-verify/spec/test-vectors/`. Exports of the subscription book use a versioned JSON format, and the import path validates supported fields.

A billing date is a calendar date in the subscription's billing timezone. Its recurrence retains the original anchor and month-end policy. Forecasts use planned renewals. Actual spending uses recorded payments. Each total is complete only when the required exchange rates are available.

Relay is an optional self-hosted Node.js and SQLite service for desktop tool usage. Clients use one-time pairing codes to receive scoped credentials. Writers upload usage events with stable identifiers and versioning so retries are idempotent. Readers consume aggregated usage and coverage through the HTTPS API. Relay does not store the local subscription book.

Desktop collectors derive usage from supported local data sources and send usage records and quota observations. Keep provider credentials, prompts, raw source logs, and subscription data away from the Relay API. Store the Relay database and its backups under restricted permissions.

The HarmonyOS `default` product can connect to Relay and the `store` product runs offline. The store target omits Internet permission and uses offline card resources. Verify core parity and test the target being distributed.
