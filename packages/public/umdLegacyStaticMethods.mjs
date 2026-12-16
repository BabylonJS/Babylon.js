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
 * Records the data properties of a UMD exports object before the bundle body runs, so that
 * {@link makeLegacyStaticMethodsConstructible} only processes the exports owned by the bundle.
 * Getters are never invoked.
 *
 * This function is serialized into the UMD bundles, so it must stay self-contained and ES2015.
 * @param {object} namespace The UMD exports object (e.g. `BABYLON` or `BABYLON.GUI`).
 * @returns {Map<string, unknown> | null} The previous values, or null when compatibility is not needed.
 */
export function snapshotLegacyNamespace(namespace) {
    // Without Symbol (ES5 runtimes, which only run the ES5 bundle), static methods are already constructible.
    if (typeof Symbol === "undefined" || !namespace || (typeof namespace !== "object" && typeof namespace !== "function")) {
        return null;
    }
    const previous = new Map();
    for (const key of Object.getOwnPropertyNames(namespace)) {
        // A Proxy-backed namespace can list a key without providing a descriptor for it.
        const descriptor = Object.getOwnPropertyDescriptor(namespace, key);
        if (descriptor) {
            previous.set(key, "value" in descriptor ? descriptor.value : descriptor);
        }
    }
    return previous;
}

/**
 * Makes the static methods of the classes exported by a UMD bundle constructible again.
 * Each static method is replaced in place by a regular function that forwards to the original
 * method, so class identity is preserved and regular calls keep their `this` binding.
 *
 * This function is serialized into the UMD bundles, so it must stay self-contained and ES2015.
 * @param {object} namespace The UMD exports object (e.g. `BABYLON` or `BABYLON.GUI`).
 * @param {Map<string, unknown>} [previous] Snapshot from {@link snapshotLegacyNamespace}. Properties
 *   holding the same value as in the snapshot belong to the host page or another bundle and are skipped.
 */
export function makeLegacyStaticMethodsConstructible(namespace, previous) {
    if (typeof Symbol === "undefined" || !namespace || (typeof namespace !== "object" && typeof namespace !== "function")) {
        return;
    }
    // Shared across bundles: packages such as materials or loaders extend the same BABYLON namespace,
    // so classes already handled by a previously loaded bundle are skipped.
    const root = typeof globalThis !== "undefined" ? globalThis : {};
    const visitedKey = Symbol.for("BABYLON.legacyConstructibleStaticMethods");
    let visited = root[visitedKey];
    if (!visited) {
        visited = new WeakSet();
        Object.defineProperty(root, visitedKey, { value: visited });
    }

    const hasOwn = Object.prototype.hasOwnProperty;
    const isConstructor = (fn) => {
        // Concise methods, arrow and async functions have no own "prototype" and are never constructors.
        // Generators have one but are not constructors either.
        if (!hasOwn.call(fn, "prototype")) {
            return false;
        }
        const tag = fn[Symbol.toStringTag];
        return tag !== "GeneratorFunction" && tag !== "AsyncGeneratorFunction";
    };
    // Only the end of the source is checked: class sources can be very long.
    const isNative = (fn) => /\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn).slice(-32));

    const wrapStaticMethods = (ctor) => {
        // Also visit non-exported base classes so inherited statics are covered, but never native ones
        // such as Array, whose statics belong to the host environment.
        for (let owner = ctor; typeof owner === "function" && owner !== Function.prototype && !visited.has(owner) && !isNative(owner); owner = Object.getPrototypeOf(owner)) {
            visited.add(owner);
            const cls = owner;
            for (const key of Object.getOwnPropertyNames(cls)) {
                const descriptor = Object.getOwnPropertyDescriptor(cls, key);
                const original = descriptor && descriptor.value;
                // Skips accessors, constructors (classes, regular and already wrapped functions) and the
                // allocation-free "ToRef" methods used on per-frame paths, which never return a new object.
                if (typeof original !== "function" || isConstructor(original) || /ToRef$/.test(key) || !descriptor.writable || !descriptor.configurable) {
                    continue;
                }
                const wrapper = function (...args) {
                    // When called with `new`, ES5 would have used the new object as `this`, which is never
                    // what a static method expects, so use the owning class instead.
                    return original.apply(new.target ? cls : this, args);
                };
                // Keep the original arity and name for code that inspects them.
                for (const property of ["length", "name"]) {
                    const propertyDescriptor = Object.getOwnPropertyDescriptor(original, property);
                    if (propertyDescriptor) {
                        Object.defineProperty(wrapper, property, propertyDescriptor);
                    }
                }
                descriptor.value = wrapper;
                Object.defineProperty(cls, key, descriptor);
            }
        }
    };

    const visitedNamespaces = new Set();
    const visitNamespace = (ns, depth, ownedOnly) => {
        if (visitedNamespaces.has(ns)) {
            return;
        }
        visitedNamespaces.add(ns);
        for (const key of Object.getOwnPropertyNames(ns)) {
            const descriptor = Object.getOwnPropertyDescriptor(ns, key);
            if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
                continue;
            }
            const value = descriptor.value;
            if (ownedOnly && previous.has(key) && previous.get(key) === value) {
                continue;
            }
            if (typeof value === "function") {
                wrapStaticMethods(value);
            } else if (depth > 0 && value && typeof value === "object") {
                // Nested namespaces such as BABYLON.Debug or BABYLON.GLTF2.
                const proto = Object.getPrototypeOf(value);
                if (proto === null || proto === Object.prototype) {
                    visitNamespace(value, depth - 1, false);
                }
            }
        }
    };

    visitNamespace(namespace, 2, !!previous);

    // The wrappers keep this scope alive, so release the namespace values it references.
    if (previous) {
        previous.clear();
    }
    visitedNamespaces.clear();
}

const SnapshotVariable = "__babylonLegacyStaticMethodsSnapshot";

/**
 * Rollup plugin making static methods constructible in UMD bundles. It only emits code for UMD
 * chunks with named exports, as other formats (such as side-effect-only IIFE scripts) have no
 * `exports` object to process.
 * @returns {import("rollup").Plugin} The Rollup plugin.
 */
export function legacyStaticMethodsPlugin() {
    let format;
    const isEnabled = (chunk) => format === "umd" && chunk.exports.length > 0;
    return {
        name: "babylon-legacy-static-methods",
        renderStart(outputOptions) {
            format = outputOptions.format;
        },
        intro(chunk) {
            return isEnabled(chunk) ? `var ${SnapshotVariable} = (${snapshotLegacyNamespace.toString()})(exports);` : "";
        },
        outro(chunk) {
            return isEnabled(chunk) ? `(${makeLegacyStaticMethodsConstructible.toString()})(exports, ${SnapshotVariable});` : "";
        },
    };
}
