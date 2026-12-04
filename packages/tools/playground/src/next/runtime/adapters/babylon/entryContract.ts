/**
 * Entry point for a `babylon-esm` Playground document.
 *
 * Export either `createScene` or a default function. When both exist, `createScene` wins.
 * The adapter creates the engine, passes it with the runner canvas, and renders the returned scene.
 */
export type BabylonEsmSceneFactory = (engine: unknown, canvas: HTMLCanvasElement) => unknown | Promise<unknown>;

/** Supported namespace shape for a compiled `babylon-esm` entry module. */
export interface IBabylonEsmEntryModule extends Record<string, unknown> {
    createScene?: BabylonEsmSceneFactory;
    default?: BabylonEsmSceneFactory;
}
