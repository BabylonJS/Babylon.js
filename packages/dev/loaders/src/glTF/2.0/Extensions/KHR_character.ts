/**
 * Re-exports the pure implementation and applies the runtime registration side effect.
 * Import "./KHR_character.pure" for tree-shakeable, side-effect-free usage.
 */
export * from "./KHR_character.types";
export * from "./KHR_character.pure";

import { RegisterKHR_character } from "./KHR_character.pure";
RegisterKHR_character();
