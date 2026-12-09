export * from "./thinEngine.lazyClear.types";
export * from "./AbstractEngine/abstractEngine.lazyClear.types";
/**
 * Re-exports the pure implementation and applies the lazy clear of the WebGL engine (see AbstractEngine.lazyClear).
 * Import thinEngine.lazyClear.pure for tree-shakeable, side-effect-free usage.
 */
export * from "./thinEngine.lazyClear.pure";

import { RegisterThinEngineLazyClear } from "./thinEngine.lazyClear.pure";
RegisterThinEngineLazyClear();
