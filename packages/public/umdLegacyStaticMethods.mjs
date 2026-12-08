/**
 * Legacy compatibility layer for the UMD (global `BABYLON`) bundles.
 *
 * The UMD bundles used to be compiled to ES5, where class static
 * methods are plain functions and can therefore be called with `new`
 * (`new BABYLON.Vector3.Zero()`, `new BABYLON.Color3.FromInts(...)`,
 * `new BABYLON.Mesh.CreateGround(...)`, ...). Because the method returns an object,
 * `new` evaluated to that object and many older snippets rely on it.
 *
 * Since the bundles target ES2015 (#18202), static methods are concise methods that are not
 * constructible, so that code throws `TypeError: ... is not a constructor`.
 * This module restores the old behavior for UMD bundles only: the ES6 `@babylonjs/*`
 * packages are not affected.
 */

/**
 * Makes the static methods of every class reachable from `namespace` constructible again.
 * Each static method is replaced in place by a regular function that forwards to the original
 * method, so class identity is preserved and regular calls keep their `this` binding.
 *
 * This function is serialized into the UMD bundles, so it must stay self-contained and ES2015.
 * @param {object} namespace The UMD exports object (e.g. `BABYLON` or `BABYLON.GUI`).
 */
export function makeLegacyStaticMethodsConstructible(namespace) {
    const hasOwn = Object.prototype.hasOwnProperty;
    // Shared across bundles: packages such as materials or loaders extend the same BABYLON namespace,
    // so classes already handled by a previously loaded bundle are skipped.
    const root = typeof globalThis !== "undefined" ? globalThis : {};
    const visitedKey = Symbol.for("BABYLON.legacyConstructibleStaticMethods");
    let visited = root[visitedKey];
    if (!visited) {
        visited = new WeakSet();
        Object.defineProperty(root, visitedKey, { value: visited });
    }

    const wrapStaticMethods = (ctor) => {
        // Also visit non-exported base classes so inherited statics are covered.
        for (let owner = ctor; typeof owner === "function" && owner !== Function.prototype && !visited.has(owner); owner = Object.getPrototypeOf(owner)) {
            visited.add(owner);
            const cls = owner;
            for (const key of Object.getOwnPropertyNames(cls)) {
                const descriptor = Object.getOwnPropertyDescriptor(cls, key);
                const original = descriptor.value;
                // Constructible functions (classes, regular functions and previously wrapped methods) own a
                // "prototype". Concise methods, arrow and async functions do not and cannot be used with `new`.
                // Accessors are skipped as they have no `value`.
                if (typeof original !== "function" || hasOwn.call(original, "prototype") || !descriptor.writable || !descriptor.configurable) {
                    continue;
                }
                descriptor.value = function (...args) {
                    // When called with `new`, ES5 would have used the new object as `this`, which is never
                    // what a static method expects, so use the owning class instead.
                    return original.apply(new.target ? cls : this, args);
                };
                Object.defineProperty(cls, key, descriptor);
            }
        }
    };

    // Namespaces are tracked per call since a later bundle can add classes to an existing namespace.
    const visitedNamespaces = new Set();
    const visitNamespace = (ns, depth) => {
        if (visitedNamespaces.has(ns)) {
            return;
        }
        visitedNamespaces.add(ns);
        for (const key of Object.keys(ns)) {
            const value = ns[key];
            if (typeof value === "function") {
                wrapStaticMethods(value);
            } else if (depth > 0 && value && typeof value === "object") {
                // Nested namespaces such as BABYLON.Debug or BABYLON.GLTF2.
                const proto = Object.getPrototypeOf(value);
                if (proto === null || proto === Object.prototype) {
                    visitNamespace(value, depth - 1);
                }
            }
        }
    };

    if (namespace && (typeof namespace === "object" || typeof namespace === "function")) {
        visitNamespace(namespace, 2);
    }
}

/**
 * Rollup `output.outro` snippet applying {@link makeLegacyStaticMethodsConstructible} to the UMD exports.
 */
export const LegacyStaticMethodsOutro = `(${makeLegacyStaticMethodsConstructible.toString()})(exports);`;
