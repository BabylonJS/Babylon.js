# Playground next: runner isolation

The runner URL is one deployment/build configuration value. The host selects the sandbox mode from whether that URL is same-origin or cross-origin; snippet code never runs in the editor document.

## Evidence

Tested with full Chromium in headless mode, with the host on port 1351 and runner on port 1371. Both frames enabled `allow-pointer-lock` and the Permissions Policy delegation below.

| Capability                           | Opaque origin (`allow-scripts`)                                                                  | Dedicated origin (`allow-scripts allow-same-origin`) |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Babylon.js ESM from esm.sh           | Passed; requests use `Origin: null` and require permissive CORS                                  | Passed with a normal runner origin                   |
| Import maps and blob modules         | Passed                                                                                           | Passed                                               |
| `localStorage`                       | `SecurityError`                                                                                  | Passed                                               |
| IndexedDB                            | `SecurityError`                                                                                  | Passed                                               |
| WebGL, WebGL2 and WebGPU             | Both WebGL contexts opened and WebGPU returned an adapter                                        | Same                                                 |
| Keyboard input and pointer lock      | Both worked after a click inside the runner                                                      | Same                                                 |
| Audio resume after an in-frame click | Passed                                                                                           | Passed                                               |
| Fullscreen after an in-frame click   | Passed with `allow="fullscreen"`                                                                 | Passed with `allow="fullscreen"`                     |
| Gamepad and WebXR API access         | `getGamepads()` and the immersive-VR support query ran without policy errors; no hardware tested | Same                                                 |
| Runner message origin at the host    | Serialized as `"null"`; authenticate with source window, run ID, and nonce                       | Exact runner origin can also be authenticated        |

The Babylon.js offline database uses IndexedDB for scene and texture caches, though storage is disabled by default. `DataStorage` falls back to in-memory storage when `localStorage` is unavailable, but direct snippet storage and persistent offline caches do not.

Public Babylon.js delivery endpoints tested (`esm.sh`, jsDelivr, and `cdn.babylonjs.com`) return `Access-Control-Allow-Origin: *`. An opaque runner still cannot assume that arbitrary user-selected module or asset hosts accept `Origin: null`.

Relevant browser requirements:

- [JavaScript module graphs use CORS](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules/Modules_on_the_web).
- [Cross-origin fullscreen must be delegated](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/fullscreen).
- [Web Audio playback remains subject to user activation](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay).
- [Immersive WebXR requires `xr-spatial-tracking`, focus, a trustworthy document, and user intent](https://developer.mozilla.org/en-US/docs/Web/API/WebXR_Device_API/Permissions_and_security).

## Configurable modes

### Same-origin runner (current deployment)

- `sandbox="allow-scripts allow-pointer-lock"`
- `allow="autoplay; fullscreen; gamepad; xr-spatial-tracking"`
- Expect runner messages to have `event.origin === "null"` and validate the exact source window, channel, protocol, run ID, and nonce.
- Never add `allow-same-origin`: a same-origin frame with both scripts and same-origin access can remove its own sandbox.

### Dedicated runner subdomain (planned)

- The current host rejects cross-origin runner URLs before mounting because an opaque frame cannot prove its final network origin before receiving source modules.
- Enable this mode only after the deployment enforces and tests the framing policy below; do not restore `allow-same-origin` merely from configuration.
- `sandbox="allow-scripts allow-same-origin allow-pointer-lock"`
- The same explicit `allow` policy.
- Validate the exact runner origin in addition to source window, channel, protocol, run ID, and nonce.
- Serve only static runner assets from `https://pgrunner.babylonjs.com`. The runner must not set its own cookies, load analytics or third-party scripts, or host authenticated endpoints.
- Before enabling this mode in production, verify the framing policy keeps editor-origin pages that execute snippets out of the runner frame, including after navigation.
- `localStorage`, IndexedDB, and Cache Storage persist on the runner origin and are shared by all snippets, including across tabs. The runner does not clear them at startup or teardown. Snippets can affect each other's data, but the editor stores no data on the runner origin.

Dedicated-origin mode preserves normal CORS and storage APIs and separates the runner from the editor DOM. It does not isolate cookies on a sibling subdomain. In anonymous Chromium on December 1, 2026, Google Analytics on the website, Playground, docs, Sandbox, forum, and Node Material Editor wrote `_ga` and `_ga_*` cookies scoped to `babylonjs.com`, even though the checked responses did not send `Set-Cookie`. Those analytics cookies will remain unchanged and can be visible to snippets on the runner.

Same-origin-enabled snippets on the runner can also write parent-domain cookies (cookie tossing) and make same-site requests to sibling hosts. Other Babylon.js services must not trust parent-domain cookies as proof of identity or authorization. Only a separate registrable domain removes the shared cookie and same-site boundary.

## Deployment requirements

- For a release, run `npm run build:production -w @tools/playground`. The preview and standalone runner share `VITE_PLAYGROUND_RUNNER_URL`, which defaults to `https://pgrunner.babylonjs.com/runner.html` in release builds. Publish only `packages/tools/playground/dist/runner/` to the runner host over HTTPS and exclude that directory from the editor deployment. CI continues to use the unchanged `npm run build:deployment` command, which keeps local and PR snapshot builds on the opaque, same-origin default.
- Set `Content-Security-Policy: frame-ancestors https://playground.babylonjs.com`. Do not add a resource policy that blocks snippet imports or assets from arbitrary hosts. Do not send `X-Frame-Options` or `Set-Cookie`.
- Do not load analytics or third-party scripts from the runner page. Do not block fullscreen, autoplay, gamepad, or `xr-spatial-tracking` through `Permissions-Policy`.
- Send `X-Content-Type-Options: nosniff` and serve `.js` with a JavaScript MIME type.
- Serve `runner.html` with `Cache-Control: no-cache` and hashed assets with immutable caching. The host must refuse incompatible runner protocol versions.

Enable the dedicated origin only after deployment verifies these requirements. No hosting or pipeline change is part of this implementation.

## Runner browser tests

The runner Playwright test expects one same-origin script by default, even with an explicit `PLAYGROUND_NEXT_URL`. When testing against `npm run serve:next -w @tools/playground`, set `PLAYGROUND_NEXT_DEV=1` alongside the preview URL to allow the known Vite development scripts.

Set `PLAYGROUND_RUNNER_URL` to the served `runner.html` when running the standalone runner Playwright tests. For a local runner, set `VITE_PLAYGROUND_RUNNER_URL` to that same URL at build time and serve the editor on a separate origin (`PLAYGROUND_BASE_URL`, default `http://127.0.0.1:1351/` for the standalone tests).
