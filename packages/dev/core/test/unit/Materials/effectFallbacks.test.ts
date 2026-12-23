import { describe, expect, it } from "vitest";
import { type Effect } from "core/Materials/effect";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { EffectFallbacks } from "core/Materials/effectFallbacks";

describe("EffectFallbacks.reduce", () => {
    const effect = {} as Effect;

    function reduceOnce(defines: string, ...fallbackDefines: string[]) {
        const fallbacks = new EffectFallbacks();
        for (const define of fallbackDefines) {
            fallbacks.addFallback(0, define);
        }
        return fallbacks.reduce(defines, effect);
    }

    it("removes the whole directive of a define that has a value", () => {
        expect(reduceOnce("#define GREEN\n#define BROKEN 1\n", "BROKEN")).toBe("#define GREEN\n");
    });

    it("leaves a define whose name starts with the removed one", () => {
        expect(reduceOnce("#define BROKEN_EXTRA\n#define BROKEN\n#define GREEN", "BROKEN")).toBe("#define BROKEN_EXTRA\n#define GREEN");
        expect(reduceOnce("#define SHADOW10\n#define GREEN", "SHADOW1")).toBe("#define SHADOW10\n#define GREEN");
    });

    it("removes every define of the rank", () => {
        expect(reduceOnce("#define FOG\n#define GREEN\n#define POINTSIZE", "POINTSIZE", "FOG")).toBe("#define GREEN");
    });

    it("keeps a multiline block comment that a bare define opens", () => {
        expect(reduceOnce("#define GREEN\n#define BROKEN /* starts here\nstill a comment\n*/\n#define BLUE", "BROKEN")).toBe(
            "#define GREEN\n/* starts here\nstill a comment\n*/\n#define BLUE"
        );
    });

    it("keeps the block comment after a define's value, which may contain a slash", () => {
        expect(reduceOnce("#define BROKEN 1.0/2.0 /* note\n*/\n#define GREEN", "BROKEN")).toBe("/* note\n*/\n#define GREEN");
        expect(reduceOnce("#define BROKEN /* before */ 1 /* after\n*/\n#define GREEN", "BROKEN")).toBe("/* after\n*/\n#define GREEN");
    });

    it("removes the comments that end on a define's line with it", () => {
        expect(reduceOnce("#define BROKEN 2 // not a block /*\n#define GREEN", "BROKEN")).toBe("#define GREEN");
        expect(reduceOnce("#define BROKEN /* closed */ 1\n#define GREEN", "BROKEN")).toBe("#define GREEN");
    });

    it("removes a define inside a block comment, keeping only the end of the comment", () => {
        expect(reduceOnce("/* commented out\n#define BROKEN BROKEN */ /* reopened\n*/\n#define GREEN", "BROKEN")).toBe("/* commented out\n*/ /* reopened\n*/\n#define GREEN");
        expect(reduceOnce("/*\n#define BROKEN BROKEN\n*/\n#define BROKEN", "BROKEN")).toBe("/*\n*/");
    });

    it("removes a define after block comments that close on its line, which GLSL reads as whitespace, and keeps the comments", () => {
        expect(reduceOnce("/* optional path */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* optional path */\n#define GREEN");
        expect(reduceOnce("\t/* a */ /* b *//**/  #define BROKEN 1 /* opens\n*/\n#define GREEN", "BROKEN")).toBe("\t/* a */ /* b *//**/ /* opens\n*/\n#define GREEN");
        expect(reduceOnce("/* optional path */ #define BROKEN_EXTRA\n#define GREEN", "BROKEN")).toBe("/* optional path */ #define BROKEN_EXTRA\n#define GREEN");
    });

    it("removes a define after the end of a block comment that an earlier line opens, and keeps the comment", () => {
        expect(reduceOnce("/* note\nstill a note */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* note\nstill a note */\n#define GREEN");
        expect(reduceOnce("/* note\n*/ /* more */ #define BROKEN /* reopened\n*/\n#define GREEN", "BROKEN")).toBe("/* note\n*/ /* more */ /* reopened\n*/\n#define GREEN");
    });

    it("removes either directive of a line that starts in a block comment, and keeps the other", () => {
        // A define inside the comment, which Babylon's preprocessor reads, before one after the end of the comment, which the driver reads.
        expect(reduceOnce("/* note\n#define BROKEN */ #define GREEN\n#define BLUE", "BROKEN")).toBe("/* note\n*/ #define GREEN\n#define BLUE");
        expect(reduceOnce("/* note\n#define GREEN */ #define BROKEN\n#define BLUE", "BROKEN")).toBe("/* note\n#define GREEN */\n#define BLUE");
        expect(reduceOnce("/* note\n#define BROKEN */ #define BROKEN 2 /* reopened\n*/\n#define BLUE", "BROKEN")).toBe("/* note\n*/ /* reopened\n*/\n#define BLUE");
    });

    it("removes the text of a comment that a line continues when Babylon's preprocessor would read it as the removed define", () => {
        // Babylon's preprocessor reads the first word of each line as a define, so "BROKEN */" would still define BROKEN.
        expect(reduceOnce("/* optional feature\nBROKEN */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* optional feature\n*/\n#define GREEN");
        expect(reduceOnce("/* note\nBROKEN is optional\n*/\n#define BROKEN\n#define GREEN", "BROKEN")).toBe("/* note\n*/\n#define GREEN");
        expect(reduceOnce("/* note\nBROKEN_EXTRA is optional */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* note\nBROKEN_EXTRA is optional */\n#define GREEN");
    });

    it("keeps the empty lines of the defines, in a block comment or not", () => {
        expect(reduceOnce("#define GREEN\n\n/* note\n\n*/\n#define BROKEN", "BROKEN")).toBe("#define GREEN\n\n/* note\n\n*/");
    });

    it("leaves a define in a block comment that its line opens, and one after other text", () => {
        expect(reduceOnce("/* #define BROKEN */\n#define GREEN", "BROKEN")).toBe("/* #define BROKEN */\n#define GREEN");
        expect(reduceOnce("/* a */ x #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* a */ x #define BROKEN\n#define GREEN");
    });
});

describe("EffectFallbacks.reduce with a mesh skinned on the GPU", () => {
    const defines = "#define SHADOW0\n#define SHADOWCSM0\n#define FOG\n#define NUM_BONE_INFLUENCERS 4";

    // A mesh skinned on the GPU, and another one that draws with the same effect.
    function setup() {
        const effect = { _bonesComputationForcedToCPU: false } as Effect;
        const sharing = { computeBonesUsingShaders: true, numBoneInfluencers: 4, material: { getEffect: () => effect } };
        const mesh = { computeBonesUsingShaders: true, numBoneInfluencers: 4, material: { getEffect: () => effect }, getScene: () => ({ meshes: [mesh, sharing] }) };
        return { effect, mesh, sharing, fallbacks: new EffectFallbacks() };
    }

    // Reduces the defines until no fallback remains, recording what each step left and whether the meshes were skinned on the GPU.
    function reduceAll(fallbacks: EffectFallbacks, effect: Effect, mesh: { computeBonesUsingShaders: boolean }, sharing: { computeBonesUsingShaders: boolean }) {
        const steps: { defines: string; gpuSkinning: boolean; sharingGpuSkinning: boolean; forcedToCPU: boolean }[] = [];
        let current = defines;
        while (fallbacks.hasMoreFallbacks && steps.length < 10) {
            current = fallbacks.reduce(current, effect);
            steps.push({
                defines: current,
                gpuSkinning: mesh.computeBonesUsingShaders,
                sharingGpuSkinning: sharing.computeBonesUsingShaders,
                forcedToCPU: effect._bonesComputationForcedToCPU,
            });
        }
        return steps;
    }

    it("switches to CPU skinning before removing any define by default", () => {
        const { effect, mesh, sharing, fallbacks } = setup();
        fallbacks.addFallback(0, "SHADOW0");
        fallbacks.addFallback(0, "SHADOWCSM0");
        fallbacks.addFallback(1, "FOG");
        fallbacks.addCPUSkinningFallback(0, mesh as unknown as AbstractMesh);

        expect(reduceAll(fallbacks, effect, mesh, sharing)).toEqual([
            { defines: "#define SHADOW0\n#define SHADOWCSM0\n#define FOG\n#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false, sharingGpuSkinning: false, forcedToCPU: true },
            { defines: "#define FOG\n#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false, sharingGpuSkinning: false, forcedToCPU: true },
            { defines: "#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false, sharingGpuSkinning: false, forcedToCPU: true },
        ]);
    });

    it("removes the defines added before CPU skinning first, and keeps the meshes skinned on the GPU until it switches", () => {
        const { effect, mesh, sharing, fallbacks } = setup();
        fallbacks.addFallbackBeforeCPUSkinning(0, "SHADOW0");
        fallbacks.addFallbackBeforeCPUSkinning(0, "SHADOWCSM0");
        fallbacks.addFallback(1, "FOG");
        fallbacks.addCPUSkinningFallback(0, mesh as unknown as AbstractMesh);

        expect(reduceAll(fallbacks, effect, mesh, sharing)).toEqual([
            { defines: "#define FOG\n#define NUM_BONE_INFLUENCERS 4", gpuSkinning: true, sharingGpuSkinning: true, forcedToCPU: false },
            { defines: "#define FOG\n#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false, sharingGpuSkinning: false, forcedToCPU: true },
            { defines: "#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false, sharingGpuSkinning: false, forcedToCPU: true },
        ]);
    });

    it("still switches to CPU skinning once only ranks before it were left", () => {
        const { effect, mesh, sharing, fallbacks } = setup();
        fallbacks.addFallbackBeforeCPUSkinning(0, "SHADOW0");
        fallbacks.addCPUSkinningFallback(0, mesh as unknown as AbstractMesh);

        expect(reduceAll(fallbacks, effect, mesh, sharing)).toEqual([
            { defines: "#define SHADOWCSM0\n#define FOG\n#define NUM_BONE_INFLUENCERS 4", gpuSkinning: true, sharingGpuSkinning: true, forcedToCPU: false },
            { defines: "#define SHADOWCSM0\n#define FOG\n#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false, sharingGpuSkinning: false, forcedToCPU: true },
        ]);
    });

    it("removes every rank up to the last one added before CPU skinning first", () => {
        const { effect, mesh, sharing, fallbacks } = setup();
        fallbacks.addFallback(0, "FOG");
        fallbacks.addFallbackBeforeCPUSkinning(1, "SHADOW0");
        fallbacks.addFallback(2, "SHADOWCSM0");
        fallbacks.addCPUSkinningFallback(0, mesh as unknown as AbstractMesh);

        expect(reduceAll(fallbacks, effect, mesh, sharing).map(({ defines, gpuSkinning }) => ({ defines, gpuSkinning }))).toEqual([
            { defines: "#define SHADOW0\n#define SHADOWCSM0\n#define NUM_BONE_INFLUENCERS 4", gpuSkinning: true },
            { defines: "#define SHADOWCSM0\n#define NUM_BONE_INFLUENCERS 4", gpuSkinning: true },
            { defines: "#define SHADOWCSM0\n#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false },
            { defines: "#define NUM_BONE_INFLUENCERS 0", gpuSkinning: false },
        ]);
    });

    it("has no fallback left after its ranks when the mesh is already skinned on the CPU, or unbound", () => {
        for (const unbind of [false, true]) {
            const { effect, mesh, sharing, fallbacks } = setup();
            fallbacks.addFallbackBeforeCPUSkinning(0, "SHADOW0");
            fallbacks.addCPUSkinningFallback(0, mesh as unknown as AbstractMesh);
            if (unbind) {
                fallbacks.unBindMesh();
            } else {
                mesh.computeBonesUsingShaders = false;
            }

            expect(reduceAll(fallbacks, effect, mesh, sharing).map(({ defines, forcedToCPU }) => ({ defines, forcedToCPU }))).toEqual([
                { defines: "#define SHADOWCSM0\n#define FOG\n#define NUM_BONE_INFLUENCERS 4", forcedToCPU: false },
            ]);
        }
    });
});
