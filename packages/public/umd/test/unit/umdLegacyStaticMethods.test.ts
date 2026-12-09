import { describe, expect, it } from "vitest";
import * as vm from "node:vm";
import type { Plugin } from "rollup";
import { makeLegacyStaticMethodsConstructible, snapshotLegacyNamespace } from "../../../umdLegacyStaticMethods.mjs";

class Base {
    public static Created = 0;

    public constructor(public value = 0) {
        Base.Created++;
    }

    public static Zero(): Base {
        return new Base(0);
    }

    public static Create(this: typeof Base, value: number): Base {
        return new this(value);
    }

    public static Clamp(value: number): number {
        return Math.min(Math.max(value, 0), 1);
    }

    public static get Accessor(): number {
        return 42;
    }
}

class Derived extends Base {}

function createNamespace() {
    class Vector {
        public constructor(public x = 0) {}

        public static Zero(): Vector {
            return new Vector(0);
        }

        public static FromInts(...values: number[]): Vector {
            return new Vector(values.length);
        }

        public static AddToRef(a: Vector, b: Vector, result: Vector): Vector {
            result.x = a.x + b.x;
            return result;
        }

        public static async LoadAsync(): Promise<Vector> {
            return new Vector(1);
        }

        public static *Convert(): Generator<number, Vector> {
            yield 0;
            return new Vector(2);
        }

        public static Arrow = (x: number): Vector => new Vector(x);
    }

    class Stage extends Array<number> {
        public static Create(): Stage {
            return new Stage();
        }
    }

    return { Vector, Stage, Nested: { Vector, Base, Derived }, Version: "1.0" };
}

describe("UMD legacy constructible static methods", () => {
    it("allows calling static methods with new and returns their result", async () => {
        const ns = createNamespace();
        makeLegacyStaticMethodsConstructible(ns);

        const NewableVector = ns.Vector as any;
        const zero = new NewableVector.Zero();
        expect(zero).toBeInstanceOf(ns.Vector);
        expect(zero.x).toBe(0);
        expect(new NewableVector.FromInts(1, 2, 3).x).toBe(3);
        expect(new NewableVector.Arrow(5).x).toBe(5);
        expect(await new NewableVector.LoadAsync()).toBeInstanceOf(ns.Vector);
        expect([...new NewableVector.Convert()]).toEqual([0]);
    });

    it("keeps regular static calls, class identity, accessors and ToRef methods unchanged", () => {
        const ns = createNamespace();
        const vectorClass = ns.Vector;
        const addToRef = ns.Vector.AddToRef;
        const accessor = Object.getOwnPropertyDescriptor(Base, "Accessor");
        makeLegacyStaticMethodsConstructible(ns);

        expect(ns.Vector).toBe(vectorClass);
        expect(ns.Vector.Zero()).toBeInstanceOf(vectorClass);
        expect(ns.Vector.FromInts(1, 2).x).toBe(2);
        expect(ns.Vector.Zero.name).toBe("Zero");
        expect(Base.Create.length).toBe(1);
        expect(Base.Clamp(5)).toBe(1);
        expect(ns.Vector.AddToRef).toBe(addToRef);
        expect(Object.getOwnPropertyDescriptor(Base, "Accessor")).toEqual(accessor);
        expect(Object.getOwnPropertyDescriptor(ns.Vector, "Zero")?.enumerable).toBe(false);
    });

    it("does not modify native base classes", () => {
        const isArray = Array.isArray;
        const ns = createNamespace();
        makeLegacyStaticMethodsConstructible(ns);

        expect(Array.isArray).toBe(isArray);
        expect(Array.isArray.length).toBe(1);
        expect(new (ns.Stage as any).Create()).toBeInstanceOf(ns.Stage);
    });

    it("preserves this for inherited static methods and uses the owner class with new", () => {
        makeLegacyStaticMethodsConstructible(createNamespace());

        expect(Derived.Create(3)).toBeInstanceOf(Derived);
        expect(Base.Create(3)).not.toBeInstanceOf(Derived);
        const created = new (Derived as any).Create(4);
        expect(created).toBeInstanceOf(Base);
        expect(created.value).toBe(4);
        // Matches ES5 semantics: a primitive result under `new` yields the new object.
        expect(typeof new (Base as any).Clamp(2)).toBe("object");
    });

    it("only processes exports added or changed since the snapshot, without invoking getters", () => {
        const host: Record<string, any> = createNamespace();
        Object.defineProperty(host, "Lazy", {
            enumerable: true,
            get: () => {
                throw new Error("Getter must not run");
            },
        });
        const previous = snapshotLegacyNamespace(host)!;
        const added = createNamespace().Vector;
        host.Added = added;
        makeLegacyStaticMethodsConstructible(host, previous);

        expect(new (added as any).Zero()).toBeInstanceOf(added);
        expect(() => new (host.Vector as any).Zero()).toThrow(TypeError);
        // Wrappers keep the helper's scope alive, so the snapshot must not keep namespace values alive.
        expect(previous.size).toBe(0);
    });

    it("is idempotent", () => {
        const ns = createNamespace();
        makeLegacyStaticMethodsConstructible(ns);
        const wrapped = ns.Vector.Zero;
        makeLegacyStaticMethodsConstructible(ns);

        expect(ns.Vector.Zero).toBe(wrapped);
    });
});

describe("UMD legacy static methods Rollup integration", () => {
    async function generateAsync(source: string, format: "umd" | "iife") {
        const { rollup } = await import("rollup");
        const { commonUMDRollupConfiguration } = await import("../../../rollupUMDHelper.mjs");
        const config = commonUMDRollupConfiguration({ devPackageName: "core" });
        const plugin = config.plugins.find((p: Plugin) => p.name === "babylon-legacy-static-methods");
        const virtualEntry: Plugin = {
            name: "virtual-entry",
            resolveId: (id) => (id === "entry" ? id : null),
            load: (id) => (id === "entry" ? source : null),
        };
        const bundle = await rollup({ input: "entry", plugins: [virtualEntry, plugin], treeshake: false });
        try {
            const { output } = await bundle.generate({ ...config.output, file: undefined, sourcemap: false, format });
            return output[0].code;
        } finally {
            await bundle.close();
        }
    }

    it("extends an existing browser namespace without touching host-owned properties", async () => {
        const code = await generateAsync("export class Vector { static Zero() { return new Vector(); } }", "umd");
        class HostClass {
            public static Make() {
                return {};
            }
        }
        const existing: Record<string, any> = { HostClass };
        Object.defineProperty(existing, "Lazy", {
            enumerable: true,
            get: () => {
                throw new Error("Getter must not run");
            },
        });
        const context = vm.createContext({ BABYLON: existing });
        vm.runInContext(code, context);

        expect(context.BABYLON).toBe(existing);
        expect(vm.runInContext("new BABYLON.Vector.Zero() instanceof BABYLON.Vector", context)).toBe(true);
        expect(() => new (HostClass as any).Make()).toThrow(TypeError);
    });

    it("loads into a Proxy-backed namespace that lists keys without descriptors", async () => {
        const code = await generateAsync("export class Vector { static Zero() { return new Vector(); } }", "umd");
        const target: Record<string, any> = {};
        const existing = new Proxy(target, { ownKeys: () => [...Reflect.ownKeys(target), "Virtual"] });
        const context = vm.createContext({ BABYLON: existing });
        vm.runInContext(code, context);

        expect(vm.runInContext("new BABYLON.Vector.Zero() instanceof BABYLON.Vector", context)).toBe(true);
    });

    it("emits nothing for side-effect-only IIFE scripts", async () => {
        const code = await generateAsync("globalThis.Loaded = class { static Make() { return {}; } };", "iife");

        expect(code).not.toContain("__babylonLegacyStaticMethodsSnapshot");
        const context = vm.createContext({});
        expect(() => vm.runInContext(code, context)).not.toThrow();
        expect(vm.runInContext("typeof Loaded", context)).toBe("function");
    });

    it("is not added to es6Mode bundles", async () => {
        const { commonUMDRollupConfiguration } = await import("../../../rollupUMDHelper.mjs");
        const config = commonUMDRollupConfiguration({ devPackageName: "core", es6Mode: true });

        expect(config.plugins.some((p: Plugin) => p.name === "babylon-legacy-static-methods")).toBe(false);
    });
});
