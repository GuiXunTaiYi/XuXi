# SubPulse contributor guide

`web-verify/` defines the interaction reference and the shared billing rules. Read its contributor guide and specification for changes to those rules. Port relevant changes to `harmonyos-app/` and verify both implementations.

Keep monetary amounts in integer minor units. Preserve billing dates in their billing timezone. Derive spent totals from recorded payments and label projections as estimates. Keep credentials and private paths out of backups, diagnostic output, and test fixtures.

Run `pnpm check` in `web-verify/`. Run `pnpm test` in each changed Node component after installing its pinned development dependencies. For HarmonyOS core parity, set `DEVECO_SDK_HOME` and use Node 24 to run `node harmonyos-app/tools/verify-core.mjs`. Device verification accepts `HDC_PATH`, `HDC_DEVICE_SERIAL`, and `SUBPULSE_BUNDLE_ID`. Use a dedicated test device or emulator.
