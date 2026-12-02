import { Foo as Bar } from "./barrel.js";

export { Bar, Bar as Baz };
export * from "./other.js";
export class Entry {}
