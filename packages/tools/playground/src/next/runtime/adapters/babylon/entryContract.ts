/**
 * Entry point for a `babylon-esm` Playground document.
 *
 * Export either `createScene` or a default function. When both exist, `createScene` wins.
 * Optionally export `createEngine` to customize engine creation. Otherwise, the adapter creates the engine.
 * The selected engine and runner canvas are passed to the scene factory.
 */
export type BabylonEsmEngineFactory = (canvas: HTMLCanvasElement) => unknown | Promise<unknown>;

export type BabylonEsmSceneFactory = (engine: unknown, canvas: HTMLCanvasElement) => unknown | Promise<unknown>;

/** Supported namespace shape for a compiled `babylon-esm` entry module. */
export interface IBabylonEsmEntryModule extends Record<string, unknown> {
    createEngine?: BabylonEsmEngineFactory;
    createScene?: BabylonEsmSceneFactory;
    default?: BabylonEsmSceneFactory;
}
