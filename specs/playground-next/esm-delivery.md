# Playground next: ESM delivery spike

Status: approved for publishing. Stream F owns implementation and deployment of the self-hosted bundles; this spike changes no publishing infrastructure or legacy Playground code.

## Delivery decision

Use two delivery paths:

1. **Babylon framework packages:** self-hosted, versioned, module-shaped bundles for stable, preview, snapshot, and local builds. Secondary bundles must consume the same core instance as the core bundle.
2. **Other browser ESM packages:** exact-pinned esm.sh entry URLs, including `@babylonjs/lite-gl`. Raw jsDelivr ESM is an unvalidated candidate, not an enabled fallback.

Use these URLs behind the opt-in preview. Keep the local bundle base configurable, with port `1374` as the default. Stream F will publish the framework bundles separately from the resolver.

## Measurements

Measured 2026-11-30 in headless Chromium from Germany with `@babylonjs/*@9.38.0` and `@babylonjs/lite-gl@1.26.0`. These are import completion or failure timings, not first-frame timings. The committed script reproduces the unbundled esm.sh and jsDelivr configurations; the bundled result came from a separate exploratory import map.

Run `node packages/tools/playground/src/next/resolve/spike/measureDelivery.mjs` from the repository root with Playwright Chromium installed. Optional arguments are the framework version, Lite GL version, and provider (`esm.sh` or `jsDelivr`). The harness reports cache hits and any observation timeout for two pages on the same loopback origin. It counts logical script loads, including failed attempts. Redirects count once, and `moduleUrls` lists only the last observed URL for each load. `completedRequestBytes` counts encoded bytes from completed final responses only; it excludes redirect hops and partial transfers. `unfinishedRequestCount` counts loads still in flight at the cutoff, not failed loads.

The historical table uses first-run counts and bytes. Those first and second runs used `about:blank` pages and did not verify browser cache reuse.

| Candidate               | First run completion | Second run | Requests | Encoded bytes | Result                                                                            |
| ----------------------- | -------------------: | ---------: | -------: | ------------: | --------------------------------------------------------------------------------- |
| esm.sh bundled          | 2.24 s until failure |     0.23 s |        8 |       2.55 MB | Secondary deep imports were unresolved when core was externalized.                |
| esm.sh exact, unbundled |              93.21 s |     1.93 s |    3,861 |      36.30 MB | Loaded, but root and secondary build variants produced different core identities. |
| jsDelivr `+esm`         |  ~51 s until failure |      ~51 s |        1 |             0 | `@babylonjs/core@9.38.0/+esm` returned HTTP 500.                                  |

Neither tested third-party configuration reliably loads the Babylon framework as one shared graph:

- Correct side-effect registration and `instanceof` behavior require one core module identity across core, loaders, GUI, materials, and Inspector.
- Babylon core has no `exports` map and supports deep subpath imports. Transforming root and deep modules independently creates duplicate singleton/class identities.
- Raw package ESM would need a transitive import map for the package's dependencies. Inspector adds React, Fluent, editor, and other Babylon peers. This spike did not measure raw jsDelivr module loading, and the `+esm` run stopped at core before reaching Lite GL.
- Both esm.sh (`X-TypeScript-Types`) and jsDelivr expose exact package declarations suitable for the editor.
- `@babylonjs/lite-gl@1.26.0` loaded from exact-pinned esm.sh and exposed `createGLEngine`.

## Local self-hosted results

Stream F's [local bundle build (#19290)](https://github.com/BabylonJS/Babylon.js/pull/19290) built all nine bundles in 6.1 s. Loading the complete validation graph made nine JavaScript requests. These are build and request measurements, not cold or warm first-frame timings.

| Bundles              |       Raw |     Gzip |
| -------------------- | --------: | -------: |
| Core                 |  8.36 MiB | 1.87 MiB |
| Inspector            | 21.72 MiB | 5.01 MiB |
| Total (nine bundles) | 33.24 MiB | 7.64 MiB |

The audit found zero export gaps and zero side-effect gaps across 4,206 public modules. glTF and debug-layer registration passed, and GUI, materials, and Inspector shared one core instance. All 122 generated UMD JS/CSS artifacts were byte-identical to the baseline.

The validation graph deliberately loads Inspector. Normal Playground startup must not fetch its 5.01 MiB gzip bundle unless the snippet imports it itself; the built-in Inspector action should load it only on first open.

## Existing evidence

BabylonJS/Babylon.js#18603 demonstrated a self-hosted single-file core bundle at about 7.0 MB raw / 1.57 MB gzip, externalized core from secondary bundles, and wired stable/snapshot/local URL selection. Its published snapshot has expired, so its size and wiring evidence were reused rather than represented as a fresh network measurement. The earlier implementation self-registered globals; Playground next needs module-shaped exports while retaining the same shared-core invariant.

BabylonJS/Babylon-Lite#944 independently reduced the self-hosted Lite engine's eager graph from 159 requests to 3 while preserving lazy chunks. This supports a small self-hosted eager bundle graph rather than a raw module tree.

## Proposed resolver policy

- Stable framework versions are immutable and resolve below `https://cdn.babylonjs.com/v<version>/esm/`.
- Preview, snapshot references, and local builds are marked mutable.
- Local framework bundles default to `http://<host>:1374/esm/`; the resolver option can replace that base without changing resolution rules.
- Third-party packages resolve their current exact npm entry version once, then the execution snapshot records that version and URL. An exact entry pin is not evidence that the transformer will reproduce a full graph of ranged transitive dependencies.
- Explicit URL mappings are preserved but marked mutable.
- Node builtins, unresolved local imports, absolute local paths, and mixed stable Babylon versions are rejected before execution.

## Publishing follow-up (Stream F)

The [local build (#19290)](https://github.com/BabylonJS/Babylon.js/pull/19290) validates bundle contents, registration, and shared core identity on port `1374`. Snapshot and CDN delivery for stable and preview builds remain separate follow-ups. Declaration profile alignment and cold and warm first-frame measurements still need validation.

The [resolver (#19287)](https://github.com/BabylonJS/Babylon.js/pull/19287) uses the pinned bundle manifest to generate per-subpath `data:` module shims. Each shim imports only its absolute package bundle URL; the saved pin remains the bundle URL. The isolated runner's effective CSP for scripts must allow these `data:` modules, including when `default-src` applies as a fallback. Keep any allowance scoped to the isolated runner, not the Playground host.
