import { getActiveEngineExclusionTags, isEngineExcluded, resolveNativeRunIdentity } from "../playwright/engineExclusionTags";

describe("native exclusion tags", () => {
    const android = getActiveEngineExclusionTags("native", { platform: "android", graphicsApi: "gles" });
    const ios = getActiveEngineExclusionTags("native", { platform: "ios", graphicsApi: "metal" });

    it("combines all-native, mobile platform, API and compound identity", () => {
        expect(android).toEqual(["native", "native-gles", "native-android", "native-android-gles"]);
        expect(ios).toEqual(["native", "native-metal", "native-ios", "native-ios-metal"]);
    });

    it("matches exclusions with OR semantics", () => {
        expect(isEngineExcluded(["native-gles", "native-metal"], android)).toBe(true);
        expect(isEngineExcluded(["native-gles", "native-metal"], ios)).toBe(true);
        expect(isEngineExcluded(["native"], ios)).toBe(true);
        expect(isEngineExcluded(["webgpu", "native-ios"], android)).toBe(false);
    });

    it("keeps compound exclusions specific to their platform and API", () => {
        expect(isEngineExcluded(["native-android-gles"], android)).toBe(true);
        expect(isEngineExcluded(["native-android-gles"], ios)).toBe(false);
        expect(isEngineExcluded(["native-android-metal"], android)).toBe(false);
    });

    it("normalizes declared platform and API aliases", () => {
        expect(resolveNativeRunIdentity({ BABYLON_NATIVE_PLATFORM: "Android", BABYLON_NATIVE_GRAPHICS_API: "OpenGLES" })).toEqual({
            platform: "android",
            graphicsApi: "gles",
        });
    });

    it("does not invent backend identity when none was supplied", () => {
        expect(getActiveEngineExclusionTags("native", resolveNativeRunIdentity({}))).toEqual(["native"]);
        expect(isEngineExcluded(undefined, android)).toBe(false);
    });

    it("does not apply native exclusions to browser projects", () => {
        expect(getActiveEngineExclusionTags("webgl2")).toEqual(["webgl2"]);
        expect(isEngineExcluded(["native", "native-d3d11"], getActiveEngineExclusionTags("webgl2"))).toBe(false);
    });
});
