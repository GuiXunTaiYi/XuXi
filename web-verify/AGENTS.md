# AGENTS.md — SubPulse (`ai-subpulse`)

For any coding agent working in this repository (Codex, Gemini, Kimi, Claude). The full rules are in `CLAUDE.md`; they apply to every agent, not only Claude. Read it first.

## Sources of truth
- `SPEC.md`: product, data model, billing-date algorithm and interactions.
- `spec/test-vectors/billing-edge-cases.json`: edge cases that must all pass.
- `design/tokens.json`: every color, type size, spacing, radius and widget size. Do not hard-code new ones.
- Decided defaults for points the spec leaves open: the table at the end of `README.md`.

## Layout
- `packages/core`: pure TypeScript (strict, lib ES2022 only). No DOM, Browser, React or Node APIs. Tests use Vitest.
- `apps/web`: React 19, Vite, Tailwind, Lucide. All storage goes through the repository in `src/lib/store.tsx`.

## Rules you must not break
1. Money is an integer in minor units (`amountMinor`). FX uses decimal strings and BigInt. A missing rate is never counted as 0, and an incomplete total is never shown as the total.
2. "Spent" comes only from recorded payments. Projections are always labelled as expected.
3. Billing dates are `YYYY-MM-DD` in the subscription's `billingZone`. Changing `displayZone` never rewrites them.
4. Backups, `.ics` exports and logs never contain API keys, tokens or credential URLs. Imports are validated and whitelisted.
5. Stored data that cannot be read is never overwritten. Production builds have no debug write interface.
6. Tests run in the machine's own timezone, so do not pin `TZ`. Do not delete, skip or weaken tests to make them pass.

## Verify before you report
```bash
pnpm install
pnpm check       # typecheck + core and web unit tests + build
pnpm test:e2e    # Playwright, 390×844 light/dark (needs a browser)
```
In your report, list the files you changed and why, the output of these commands, and anything you could not verify.
