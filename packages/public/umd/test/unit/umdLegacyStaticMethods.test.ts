import { describe, expect, it } from "vitest";
import { LegacyStaticMethodsOutro, makeLegacyStaticMethodsConstructible } from "../../../umdLegacyStaticMethods.mjs";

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

        public static async LoadAsync(): Promise<Vector> {
            return new Vector(1);
        }

        public static Arrow = (x: number): Vector => new Vector(x);
    }

    return { Vector, Nested: { Vector, Base, Derived }, Version: "1.0" };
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
    });

    it("keeps regular static calls, class identity and accessors unchanged", () => {
        const ns = createNamespace();
        const vectorClass = ns.Vector;
        const accessor = Object.getOwnPropertyDescriptor(Base, "Accessor");
        makeLegacyStaticMethodsConstructible(ns);

        expect(ns.Vector).toBe(vectorClass);
        expect(ns.Vector.Zero()).toBeInstanceOf(vectorClass);
        expect(ns.Vector.FromInts(1, 2).x).toBe(2);
        expect(Base.Clamp(5)).toBe(1);
        expect(Object.getOwnPropertyDescriptor(Base, "Accessor")).toEqual(accessor);
        expect(Object.getOwnPropertyDescriptor(ns.Vector, "Zero")?.enumerable).toBe(false);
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

    it("is idempotent and handles classes added to an already processed namespace", () => {
        const ns: Record<string, any> = createNamespace();
        makeLegacyStaticMethodsConstructible(ns);
        const wrapped = ns.Vector.Zero;
        ns.Later = createNamespace().Vector;
        makeLegacyStaticMethodsConstructible(ns);

        expect(ns.Vector.Zero).toBe(wrapped);
        expect(new ns.Later.Zero()).toBeInstanceOf(ns.Later);
    });

    it("produces a self-contained outro that runs against the UMD exports object", () => {
        const ns = createNamespace();
        new Function("exports", LegacyStaticMethodsOutro)(ns);

        expect(new (ns.Vector as any).Zero()).toBeInstanceOf(ns.Vector);
    });

    it("is applied to UMD bundles but not to es6Mode bundles", async () => {
        const { commonUMDRollupConfiguration } = await import("../../../rollupUMDHelper.mjs");

        expect(commonUMDRollupConfiguration({ devPackageName: "core" }).output.outro).toBe(LegacyStaticMethodsOutro);
        expect(commonUMDRollupConfiguration({ devPackageName: "core", es6Mode: true }).output.outro).toBeUndefined();
    });
});
