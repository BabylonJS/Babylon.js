/**
 * Exclusion tags for visualization config `excludedEngines`.
 *
 * Web (unchanged): "webgl1" | "webgl2" | "webgpu" | ...
 *
 * Native mobile tags (combinable — OR semantics):
 *   "native"                         → every native mobile backend/platform
 *   "native-gles" | "native-metal"    → one graphics API
 *   "native-android" | "native-ios"   → one platform
 *   compounds                         → "native-android-gles" or "native-ios-metal"
 *
 * Examples:
 *   excludedEngines: ["native"]
 *   excludedEngines: ["native-gles", "native-metal"]
 *   excludedEngines: ["webgpu", "native-android"]
 *   excludedEngines: ["native-android-gles", "native-ios-metal"]
 */

export type NativeGraphicsApi = "gles" | "metal" | "unknown";
export type NativePlatform = "android" | "ios" | "unknown";

export interface NativeRunIdentity {
    graphicsApi: NativeGraphicsApi;
    platform: NativePlatform;
}

const graphicsApiAliases: Record<string, NativeGraphicsApi> = {
    gles: "gles",
    opengles: "gles",
    es: "gles",
    metal: "metal",
    mtl: "metal",
};

const platformAliases: Record<string, NativePlatform> = {
    android: "android",
    ios: "ios",
};

function normalizeToken(value: string | undefined | null): string {
    return (value ?? "").trim().toLowerCase().replace(/[_\s]+/g, "-");
}

export function normalizeNativeGraphicsApi(value: string | undefined | null): NativeGraphicsApi {
    const key = normalizeToken(value).replace(/^native-/, "");
    return graphicsApiAliases[key] ?? "unknown";
}

export function normalizeNativePlatform(value: string | undefined | null): NativePlatform {
    const key = normalizeToken(value).replace(/^native-/, "");
    return platformAliases[key] ?? "unknown";
}

/**
 * Resolve native run identity from env (CI/local).
 *   BABYLON_NATIVE_GRAPHICS_API = gles | metal
 *   BABYLON_NATIVE_PLATFORM     = android | ios
 */
export function resolveNativeRunIdentity(env: NodeJS.ProcessEnv = process.env): NativeRunIdentity {
    return {
        graphicsApi: normalizeNativeGraphicsApi(env.BABYLON_NATIVE_GRAPHICS_API),
        platform: normalizeNativePlatform(env.BABYLON_NATIVE_PLATFORM),
    };
}

/**
 * Active tags for the current Playwright engine project / native host.
 * A test is skipped when any `excludedEngines` entry is in this set.
 */
export function getActiveEngineExclusionTags(engineType: string, nativeIdentity?: NativeRunIdentity): string[] {
    const type = engineType.toLowerCase();
    if (type !== "native") {
        return [type];
    }

    const identity = nativeIdentity ?? resolveNativeRunIdentity();
    const tags = new Set<string>(["native"]);

    if (identity.graphicsApi !== "unknown") {
        tags.add(`native-${identity.graphicsApi}`);
    }
    if (identity.platform !== "unknown") {
        tags.add(`native-${identity.platform}`);
    }
    if (identity.graphicsApi !== "unknown" && identity.platform !== "unknown") {
        // Compound: exclude only this platform+backend pairing
        tags.add(`native-${identity.platform}-${identity.graphicsApi}`);
    }

    return [...tags];
}

export function isEngineExcluded(excludedEngines: string[] | undefined, activeTags: string[]): boolean {
    if (!excludedEngines || excludedEngines.length === 0) {
        return false;
    }
    const active = new Set(activeTags.map((t) => t.toLowerCase()));
    return excludedEngines.some((tag) => active.has(String(tag).toLowerCase()));
}
