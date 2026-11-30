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

### Dedicated uncredentialed runner origin (recommended)

- `sandbox="allow-scripts allow-same-origin allow-pointer-lock"`
- The same explicit `allow` policy.
- Validate the exact runner origin in addition to source window, channel, protocol, run ID, and nonce.
- Serve only static runner assets over HTTPS, with no application cookies, credentials, tokens, or authenticated endpoints.
- Before enabling this mode in production, verify the framing policy keeps editor-origin pages that execute snippets out of the runner frame, including after navigation.
- Clear `localStorage`, IndexedDB, and Cache Storage during trusted bootstrap and teardown unless persistent storage becomes an explicit capability.

The dedicated-origin mode is recommended because it preserves normal CORS and storage APIs while the cross-origin boundary prevents snippet code from reaching the editor DOM or removing the iframe sandbox. The opaque mode remains the safe fallback until that origin is deployed. No hosting or pipeline change is part of the initial implementation.
