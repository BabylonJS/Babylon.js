# Playground next: architecture and working rules

## Layout

The preview is a second Vite entry in `packages/tools/playground`, built beside the legacy app.

| Path                            | Purpose                                                                                                                                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next/index.html`               | Preview HTML, deployed at `next/index.html`.                                                                                                         |
| `vite.next.config.ts`           | Preview build. Bundles `core` utilities and `shared-ui-components`; never uses the `BABYLON` global. Writes only `dist/next` and `dist/next-assets`. |
| `src/next/main.tsx`             | Bootstraps `MakeModularTool` and registers services.                                                                                                 |
| `src/next/contracts/`           | Shared contracts: document, runner bridge, runtime adapters, host services.                                                                          |
| `src/next/mocks/`               | In-memory mock services so each stream works independently.                                                                                          |
| `test/next.playground.test.ts`  | Preview browser tests (Playwright `playground` project).                                                                                             |
| `test/compatibilityCorpus.json` | Legacy snippets that must keep working.                                                                                                              |

Commands, from `packages/tools/playground`:

- `npm run serve:next` serves the preview at `http://localhost:1339/next/`.
  When testing against this dev server, the [runner browser test](runner-isolation.md#runner-browser-test) also needs `PLAYGROUND_NEXT_DEV=1` alongside `PLAYGROUND_NEXT_URL`.
- `npm run build:next` builds the preview only. `npm run build` and `npm run build:deployment` build legacy first, then the preview.
- Run browser tests against a build with `PLAYGROUND_BASE_URL=http://127.0.0.1:1338/ npx playwright test -c ./playwright.config.ts --project=playground` from the repo root while `npx vite preview --port 1338` serves `dist`. That runs the legacy and preview tests together, as CI does against the deployed snapshot.
- Preview tests are opt-in: without `PLAYGROUND_BASE_URL` or `PLAYGROUND_NEXT_URL` (for example `http://localhost:1339/next/` with `serve:next`) they are skipped, so legacy-only runs need no preview server. Every preview test file must follow this pattern and wait for `#root[data-playground-next-ready="true"]`, which `src/next/readyService.ts` sets once the shell and all core services exist.

## Components

```mermaid
flowchart TB
    Shell["Fluent shell"] --> Doc["Document service"]
    Shell --> Editor["Editor service"]
    Doc --> Resolve["Resolver service"]
    Editor --> Resolve
    Resolve --> Run["Run service + bridge"]
    Run --> Runner["Isolated runner frame (separate origin)"]
    Runner --> BJS["Babylon.js ESM adapter"]
    Runner --> Generic["Generic ESM module adapter"]
    Runner --> Classic["Classic compatibility adapter"]
    Doc <--> Store["Snippet service via @tools/snippet-loader"]
```

- **Document service** owns the current document, its origin, dirty state, local drafts, and snippet load/save/fork through `@tools/snippet-loader`.
- **Editor service** owns Monaco models, per-profile type environments, diagnostics, and navigation.
- **Resolver service** compiles local files and resolves imports into a serializable `IExecutionSnapshot`, pinned to the document's framework build, with a single Babylon core identity per run.
- **Run service** owns the runner frame, the run lifecycle, console capture, and errors. The runner is a fresh frame per run on an uncredentialed origin; messages are validated by origin, source, channel, protocol, run ID, and nonce.
- **Runtime adapters** run inside the frame and implement a lifecycle contract only: capabilities, run, resize, Inspector, dispose.

## Document format

Modern documents use format version 3 (see `src/next/contracts/document.ts`), carried inside the existing snippet envelope. Readers (snippet-loader, babylonServer, helper scripts, CLI and MCP consumers) must understand V3 before any writer emits it. Documents without explicit runtime metadata keep their historical meaning. Loading never rewrites or republishes a snippet.

The opt-in preview accepts `#ID` (revision `0`) and `#ID#revision`, and the Open command accepts the same references. Save uses the V3 codec and advances the current snippet revision on success. A new workspace, Save As, or Save on a compatible legacy snippet creates a new ID so the legacy snippet and its links are not changed. If Next cannot run the legacy source, Save leaves the original Classic link intact. Modern source can still be saved if it cannot run yet. If ESM resolution fails, Save keeps only replayable package pins from the earlier resolution and marks verification incomplete. Save warns when dependencies cannot be verified, including for Classic dynamic imports. It does not pin arbitrary assets loaded at runtime. A timed-out POST is not retried automatically because the server may have committed it. Save only updates the URL if the user has not navigated away from its history entry. If restoring that destination fails, the URL is preserved and Save and Share stay disabled until a document matching the URL is opened or the user explicitly opens another document or starts a new one.

Share copies a preview link to the saved revision, not the current local edits. Drafts are stored separately from the legacy Playground, per snippet revision or in the new-snippet workspace. Open checks for the latest exact-revision draft after the snippet request settles, including when it fails. New from a loaded snippet resumes the workspace draft if one exists. New requires explicit discard of dirty edits; Open requires it if local storage cannot keep the latest edits. Draft cleanup checks that storage still contains the version this tab last restored or wrote.

Monaco loads Babylon declarations for the document's framework pin. Classic includes the injected `engine` and `canvas` globals; Babylon ESM uses ambient package and deep-import adapters backed by the UMD declarations. These adapters approximate module exports for editing and do not determine what the runtime can import.

Generic ESM IntelliSense collects authored imports, including type-only imports, without requiring the document to compile. It uses the same saved pins, per-document version lookups, and CDN as Run and Save. When saved versions disagree, imports that survive TypeScript emit determine the runtime pin for that package. Declaration lookup prefers the browser export condition and can use its explicit types even if runtime resolution falls through to another condition. Missing required files, unsupported JSON re-exports, and graphs over budget fall back to `any` instead of installing an incomplete graph. Side-effect-only asset imports do not require a declaration stub. Traversal runs up to four reads at once, with a limit of 128 files (including probes and metadata) and 2 MiB per package. Successful reads and 404s are cached for the eight most recently used pinned package versions; transient failures are retried on the next edit or reopen. Switching documents cancels pending declaration reads. Authored URL overrides are not used for declaration acquisition.

### Generic browser ESM

Set `runtime` to `"esm-module"` in a V3 document. Its `entry` file must default-export a function receiving `{ canvas, signal }`. The function can be async and may return a cleanup function (also optionally async). The runner reports **Running** after initialization finishes, even if the module does not draw. Stop or rerun aborts `signal` and gives the runner a short window to call and await cleanup before removing the frame. Use the signal to cancel pending work, and clean up partially allocated resources before throwing during initialization.

The module owns its rendering, sizing, and render loop. The runner does not inject Babylon globals or create an engine, and Inspector, backend selection, and FPS reporting do not apply. Console output and errors use the same runner bridge as the other profiles. The default template uses `@babylonjs/lite-gl`; it can be replaced by any browser ESM code. Bare package imports use saved exact-version pins when available or share an exact version lookup for the open document; browser modules must be loadable via CORS from the runner's opaque origin.

Example V3 documents (use as the document in a V3 snippet envelope, then open the snippet in Next):

- [Babylon Lite GL](examples/lite-gl.json) uses the pinned `@babylonjs/lite-gl` WebGL2 engine to clear the canvas and disposes it on Stop.
- [gl-matrix](examples/gl-matrix.json) uses a non-Babylon package to position a rectangle on a 2D canvas. Save captures the resolved package version.

## Streams and file ownership

Each stream works in its own branch and lands one small PR at a time (about 600 non-generated lines or fewer). File ownership is exclusive. To change files outside your area, ask the coordinator.

| Stream                  | Owns                                                                                                                            | Responsibility                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A. Document and sharing | `packages/tools/snippetLoader/**`, `.github/scripts/visual-testing/**`, `src/next/document/**`, `test/compatibilityCorpus.json` | V3 codec and readers, legacy and Lite payload recognition, document service, drafts, corpus. |
| B. Runner and lifecycle | `src/next/runtime/**`, runner HTML and Vite input                                                                               | Runner frame, typed bridge, run service, console and errors, cleanup.                        |
| C. Fluent shell and UX  | `src/next/shell/**`, `src/next/components/**`                                                                                   | Layout, toolbar, status, console and problems panels, narrow layout, themes, keyboard.       |
| D. Editor service       | `src/next/editor/**`; coordinated edits to `src/tools/monaco/**`                                                                | Monaco host, workers in dev and production, type profiles, diagnostics, source maps.         |
| E. ESM delivery         | `src/next/resolve/**`, spike scripts                                                                                            | Measure self-hosted versioned bundles vs. exact-pinned ESM CDN, decide, build the resolver.  |

The coordinator owns `src/next/contracts/**`, `src/next/main.tsx`, `src/next/readyService.ts`, `vite.next.config.ts`, `test/next.playground.test.ts`, `package.json`, and `package-lock.json`. Each stream owns its own browser test file, `test/next.<stream>.playground.test.ts` (for example `next.shell.playground.test.ts`), which the `playground` Playwright project picks up. When a stream's real service lands, that stream's PR swaps its mock for the real service in `main.tsx`; that one-line edit is allowed. Stream-specific Vite plugins live in the stream's own folder and are imported by the config through a coordinator-reviewed change.

Runtime streams: G (Babylon.js ESM adapter), H (workflow wiring), I (classic compatibility), J (generic ESM module and `@babylonjs/lite-gl`).

## Per-PR checklist

0. Open a PR only when every PR it depends on has merged to master. Until then, keep committing to your branch, keep it rebased on its base branch, and report "ready to open" to the coordinator. When dependencies merge, rebase onto master, re-run the checklist, and open the PR ready for review. Independent work may open a PR right away.
1. Legacy impact stated in the PR description. If any legacy file, shared package, or build script changes, prove no behavior change (tests, artifact diff).
2. Targeted unit tests for new behavior, plus existing Playground and snippet-loader unit tests: `npx vitest run --project=unit packages/tools/playground packages/tools/snippetLoader`.
3. `npm run typecheck -w @tools/playground` and `npm run build:deployment -w @tools/playground`.
4. Playground browser tests (legacy and preview) against the production build.
5. `npm run format:check` and `npm run lint:check`.
6. Contracts change only through coordinator-reviewed PRs.
