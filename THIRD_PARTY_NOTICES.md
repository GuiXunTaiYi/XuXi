# Third-Party Notices & Trademark Disclaimer

## 1. Trademark & Non-Affiliation Disclaimer

All product names, service names, and trademarks referenced in preset templates or documentation (including Claude, Anthropic, ChatGPT, OpenAI, Cursor, Gemini, Google, GitHub Copilot, Kimi, Moonshot AI, OpenRouter, DeepSeek, Magpie, and HarmonyOS) are the property of their respective owners.

This project is an independent open-source utility and is **not affiliated with, sponsored by, or endorsed by** any of the listed service providers. Preset template prices and billing links are provided for personal bookkeeping reference only and do not represent live or official pricing.

- `magpie-sync/` is an **independent, unofficial collector** compatible with Magpie's documented Cursor Usage API.
- `cli-usage-sync/` is an **independent, read-only local log collector** for desktop CLI session usage logs.

## 2. Project License Scope

Original source code, documentation, design tokens, and original vector/raster icons (`icon.svg`, `icon-maskable.svg`, `favicon.svg` and icons rasterized from them) in this repository are licensed under the [MIT License](./LICENSE).

Third-party dependencies retain their own licenses and copyright notices. When distributing compiled artifacts (such as Web static bundles, HarmonyOS HAP packages, or container images), retain all applicable third-party license texts and notices for the exact versions bundled.

## 3. Notable Third-Party Components

### Web Runtime (`web-verify/apps/web`)
- **React / ReactDOM** — MIT License (Meta Platforms, Inc. and affiliates)
- **Lucide React** — ISC License (Lucide Contributors)
- **Inter Variable (`@fontsource-variable/inter`)** — SIL Open Font License 1.1 (OFL-1.1)
- **JetBrains Mono (`@fontsource/jetbrains-mono`)** — SIL Open Font License 1.1 (OFL-1.1)

*(Note: Build-time-only tooling in `devDependencies`, such as Vite [MIT], Tailwind CSS [MIT], TypeScript [Apache-2.0], Vitest [MIT], Playwright [Apache-2.0], and transitive build dependency Lightning CSS [MPL-2.0], is used during compilation/testing and not redistributed as runtime code in static web bundles. If any toolchain binary or container base image such as `node:24-bookworm-slim` is publicly redistributed, generate a version-pinned SBOM and include full notices from the exact installed packages.)*

### Backend & Collectors (`relay/`, `cli-usage-sync/`, `magpie-sync/`)
- **Zero third-party runtime dependencies** (built purely on Node.js 24 built-in modules including `node:sqlite`).
- Dev/test dependencies only: TypeScript (Apache-2.0), Vitest (MIT), `@types/node` (MIT).

### HarmonyOS App (`harmonyos-app/`)
- App icons (`app_icon.png`, `background.png`, `foreground.png`, `startIcon.png`, and `ohosTest` `icon.png`) are generated from this repository's original vector artwork (`web-verify/apps/web/public/icon.svg` & `icon-maskable.svg`).
- Subscription brand glyphs incorporate [Lobe Icons Static SVG 1.107.0](https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.107.0) (MIT, Copyright (c) 2023 LobeHub) and [Simple Icons 16.0.0](https://github.com/simple-icons/simple-icons/tree/16.0.0) (CC0-1.0 project license, with individual marks subject to their [brand terms](https://github.com/simple-icons/simple-icons/blob/16.0.0/DISCLAIMER.md)). The paths are retained locally and some arcs are converted to cubic curves for ArkUI.
- `harmonyos-app/entry/src/main/ets/core/brandGlyphs.ets` uses these marks to identify services in subscription records. Trademark rights remain with their owners, and the marks imply no affiliation, sponsorship, or endorsement.
- The WPS Office, QQ Music and Baidu Netdisk glyphs are hand-drawn monochrome adaptations of the marks shown on the [WPS Office site](https://www.wps.com/enterprise-general-terms-conditions/), [QQ Music App Store listing](https://apps.apple.com/cn/app/id414603431) and [Baidu Netdisk App Store listing](https://apps.apple.com/us/app/id554602005).
- Dev/test dependencies: `@ohos/hypium` and `@ohos/hamock` (OpenHarmony test frameworks, dev-only).

#### Lobe Icons MIT license

```text
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
