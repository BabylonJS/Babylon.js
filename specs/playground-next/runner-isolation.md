# Playground next: runner isolation

The runner URL is one deployment/build configuration value. All runner frames remain opaque, including when the release artifact is served from a dedicated origin; snippet code never runs in the editor document.

## Evidence

Tested with full Chromium in headless mode, with the host on port 1351 and runner on port 1371. Both frames enabled `allow-pointer-lock` and the Permissions Policy delegation below.

| Capability                           | Opaque runner frame                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Babylon.js ESM from esm.sh           | Passed; requests use `Origin: null` and require permissive CORS                                  |
| Import maps and blob modules         | Passed                                                                                           |
| `localStorage`                       | `SecurityError`                                                                                  |
| IndexedDB                            | `SecurityError`                                                                                  |
| WebGL, WebGL2 and WebGPU             | Both WebGL contexts opened and WebGPU returned an adapter                                        |
| Keyboard input and pointer lock      | Both worked after a click inside the runner                                                      |
| Audio resume after an in-frame click | Passed                                                                                           |
| Fullscreen after an in-frame click   | Passed with `allow="fullscreen"`                                                                 |
| Gamepad and WebXR API access         | `getGamepads()` and the immersive-VR support query ran without policy errors; no hardware tested |
| Runner message origin at the host    | Serialized as `"null"`; authenticate with source window, channel, protocol, run ID, and nonce    |

The Babylon.js offline database uses IndexedDB for scene and texture caches, though storage is disabled by default. `DataStorage` falls back to in-memory storage when `localStorage` is unavailable, but direct snippet storage and persistent offline caches do not.

Public Babylon.js delivery endpoints tested (`esm.sh`, jsDelivr, and `cdn.babylonjs.com`) return `Access-Control-Allow-Origin: *`. An opaque runner still cannot assume that arbitrary user-selected module or asset hosts accept `Origin: null`.

Relevant browser requirements:

- [JavaScript module graphs use CORS](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules/Modules_on_the_web).
- [Cross-origin fullscreen must be delegated](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/fullscreen).
- [Web Audio playback remains subject to user activation](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay).
- [Immersive WebXR requires `xr-spatial-tracking`, focus, a trustworthy document, and user intent](https://developer.mozilla.org/en-US/docs/Web/API/WebXR_Device_API/Permissions_and_security).

## Runner sandbox

- `sandbox="allow-scripts allow-pointer-lock"`
- `allow="autoplay; fullscreen; gamepad; xr-spatial-tracking"`
- Expect runner messages to have `event.origin === "null"` and validate the exact source window, channel, protocol, run ID, and nonce.
- Never add `allow-same-origin`, including for the dedicated runner URL. The permission follows the iframe across redirects and later navigations. A snippet could navigate to an editor-origin page that executes code and then access the parent editor.
- A future same-origin-enabled runner requires a separate registrable domain and a browser-enforced navigation boundary, such as an editor CSP that limits `frame-src` to the runner origin. A sibling `babylonjs.com` subdomain is insufficient because it can expose script-readable parent-domain cookies.
- The dedicated release origin remains useful as defence in depth and as an independently deployable artifact, but the opaque sandbox means storage APIs remain unavailable and runner messages continue to have a `"null"` origin.

## Deployment requirements

- For a release, run `npm run build:production -w @tools/playground`. The preview and standalone runner share `VITE_PLAYGROUND_RUNNER_URL`, which defaults to `https://pgrunner.babylonjs.com/runner.html` in release builds. Publish only `packages/tools/playground/dist/runner/` to the runner host over HTTPS and exclude that directory from the editor deployment. CI continues to use the unchanged `npm run build:deployment` command. Both builds use the opaque sandbox.
- Set `Content-Security-Policy: frame-ancestors https://playground.babylonjs.com`. Do not add a resource policy that blocks snippet imports or assets from arbitrary hosts. Do not send `X-Frame-Options` or `Set-Cookie`.
- Do not load analytics or third-party scripts from the runner page. Do not block fullscreen, autoplay, gamepad, or `xr-spatial-tracking` through `Permissions-Policy`.
- Send `X-Content-Type-Options: nosniff` and serve `.js` with a JavaScript MIME type.
- Serve `runner.html` with `Cache-Control: no-cache` and hashed assets with immutable caching. The host must refuse incompatible runner protocol versions.

The release build packages the runner separately; hosting configuration remains outside this implementation. The framing policy is defence in depth and does not replace the opaque sandbox.

## Runner browser tests

The runner Playwright test expects one same-origin script by default, even with an explicit `PLAYGROUND_NEXT_URL`. When testing against `npm run serve:next -w @tools/playground`, set `PLAYGROUND_NEXT_DEV=1` alongside the preview URL to allow the known Vite development scripts.

Set `PLAYGROUND_RUNNER_URL` to the served `runner.html` when running the standalone runner Playwright tests. For a local runner, set `VITE_PLAYGROUND_RUNNER_URL` to that same URL at build time and serve the editor on a separate origin (`PLAYGROUND_BASE_URL`, default `http://127.0.0.1:1351/` for the standalone tests).
