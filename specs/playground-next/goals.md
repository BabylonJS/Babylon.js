# Playground next: goals

The Playground is how the community tries Babylon.js, explains techniques, and shares reproducible problems. A link to a working idea must stay the core of the product. This effort modernizes it without turning it into a hosted IDE.

## Non-negotiable rule

**The current Playground must not break.** Until the full modernization is reviewed and explicitly approved, the legacy app, its behavior, every existing link form, and every saved snippet keep working exactly as today.

- No change alters legacy runtime behavior, default routes, URL handling, UI, storage keys, or snippet output.
- Legacy build output stays byte-identical unless a change to it is deliberately reviewed.
- Shared code (for example `@tools/snippet-loader`) changes only additively, with legacy paths covered by tests before and after.
- The preview is reachable only through its own opt-in route (`next/index.html`). Nothing redirects legacy users to it.
- Every PR that touches legacy files, shared packages, or deployment states its legacy impact and proves it with tests or an artifact comparison.

## Goals for the opt-in preview

- Fluent interface on the shared modular tool shell, matching Inspector v2.
- Equal editor and preview panes, clear run states, console and problems, keyboard and narrow-screen support.
- ESM-first Babylon.js authoring with version-matched Monaco language services.
- Isolated execution: snippet code never runs in the editor page.
- Reproducible sharing: new shares pin resolved framework and dependency versions.
- A labeled compatibility path for existing snippets, plus a one-click route to the legacy Playground.
- `@babylonjs/lite-gl` and other browser ESM packages usable through a generic module entry.

## Not in scope

Accounts, collaboration, cloud workspaces, terminals, package scripts, a Node runtime, asset uploads, AI authoring, plugins, side-by-side engine comparison, automatic engine conversion, and `lite-compat` as a runtime. Babylon Lite consolidation is a later phase.
