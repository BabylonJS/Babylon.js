export * from "./abstractEngine.lazyClear.types";
/**
 * Re-exports pure implementation and applies runtime side effects.
 * Import abstractEngine.lazyClear.pure for tree-shakeable, side-effect-free usage.
 */
export * from "./abstractEngine.lazyClear.pure";

import { RegisterAbstractEngineLazyClear } from "./abstractEngine.lazyClear.pure";
RegisterAbstractEngineLazyClear();
