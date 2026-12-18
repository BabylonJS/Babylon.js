import { Second as First, Third as Second, Foo as Third, Foo as Bar } from "./barrel.js";

export { First, Second, Third, Bar, Bar as Baz };
export * from "./other.js";
export class Entry {}
