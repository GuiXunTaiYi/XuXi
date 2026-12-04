# SubPulse (XuXi)

SubPulse tracks subscriptions, billing dates, and observed desktop AI tool usage.

## Demo

https://github.com/GuiXunTaiYi/XuXi/releases/download/v1.0.0/xuxi-promo-landscape-16x9.mp4

> Portrait 9:16 promo video is also available on the [v1.0.0 release page](https://github.com/GuiXunTaiYi/XuXi/releases/tag/v1.0.0).

| Directory | Contents |
| --- | --- |
| [web-verify](./web-verify/) | Offline-first web app, design tokens, and TypeScript billing core |
| [harmonyos-app](./harmonyos-app/) | ArkTS app, reminders, and home-screen widgets |
| [relay](./relay/) | Self-hosted HTTPS-facing usage ledger backed by SQLite |
| [cli-usage-sync](./cli-usage-sync/) | Desktop CLI usage collector |
| [magpie-sync](./magpie-sync/) | Independent collector for the Magpie Cursor Usage API |

For the web app, install Node.js and pnpm. In `web-verify`, run `pnpm install --frozen-lockfile` followed by `pnpm dev`. Run `pnpm check` to type-check, test, and build.

For HarmonyOS, open `harmonyos-app` in DevEco Studio with the API 26 SDK. The `default` product includes optional Relay features and the `store` product omits Internet permission. Each product targets its own entry build. Choose your own bundle IDs before distribution and set up signing in a local copy. The committed profile has no signing material. Set `DEVECO_SDK_HOME` to the SDK root and run `node harmonyos-app/tools/verify-core.mjs` from this directory using Node 24.

Use Node 24 for Relay and both collectors. Each component includes setup instructions and a `pnpm test` command after installing its development dependencies.

See [DESIGN.md](./docs/DESIGN.md), the [MIT license](./LICENSE), and [third-party notices](./THIRD_PARTY_NOTICES.md).
