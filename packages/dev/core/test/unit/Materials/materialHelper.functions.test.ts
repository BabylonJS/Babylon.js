import { describe, it, expect, vi } from "vitest";
import {
    AddMissingUniformsAndSamplersOfLightKind,
    PrepareUniformsAndSamplersForLight,
    PrepareDefinesForBones,
    PrepareDefinesForLights,
    PrepareDefinesForOIT,
    GetSupportedSimultaneousLights,
    BindLights,
    AreLightsTexturesReady,
    AreLightsReady,
    PrepareAttributesForInstances,
} from "core/Materials/materialHelper.functions";
import { MaterialHelper } from "core/Materials/materialHelper";
import { Logger } from "core/Misc/logger";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type Scene } from "core/scene";
import { MaterialDefines } from "core/Materials/materialDefines";

describe("PrepareUniformsAndSamplersForLight", () => {
    it("keeps clustered light tile masks as textures by default", () => {
        const uniforms: string[] = [];
        const samplers: string[] = [];

        PrepareUniformsAndSamplersForLight(0, uniforms, samplers, false, null, false, false, true);

        expect(samplers).toContain("lightDataTexture0");
        expect(samplers).toContain("tileMaskTexture0");
    });

    it("does not add a clustered light tile mask texture when using a storage buffer", () => {
        const uniforms: string[] = [];
        const samplers: string[] = [];

        PrepareUniformsAndSamplersForLight(0, uniforms, samplers, false, null, false, false, true, false, true);

        expect(samplers).toContain("lightDataTexture0");
        expect(samplers).not.toContain("tileMaskTexture0");
    });

    it("only adds the uniform buffers with updateOnlyBuffersList", () => {
        for (const prepare of [PrepareUniformsAndSamplersForLight, MaterialHelper.PrepareUniformsAndSamplersForLight]) {
            // A plain light first fills the slot's resources
            const uniforms: string[] = [];
            const samplers: string[] = [];
            prepare(0, uniforms, samplers);
            const uniformsBefore = uniforms.slice();
            const samplersBefore = samplers.slice();
            const uniformBuffers: string[] = [];

            // The lists of a fixed layout, for a light of every kind
            prepare(0, uniforms, samplers, true, uniformBuffers, true, true, true, true);

            expect(uniformBuffers).toEqual(["Light0"]);
            expect(uniforms).toEqual(uniformsBefore);
            expect(samplers).toEqual(samplersBefore);
        }
    });
});

describe("AddMissingUniformsAndSamplersOfLightKind", () => {
    it("adds the resources of the light's kind to lists that already hold the slot's resources, once", () => {
        const uniforms: string[] = [];
        const samplers: string[] = [];
        // A plain light first fills the slot's resources
        PrepareUniformsAndSamplersForLight(0, uniforms, samplers);
        const plainUniforms = uniforms.length;

        // Then the lists are updated for a light of another kind in the slot, twice
        for (let update = 0; update < 2; update++) {
            AddMissingUniformsAndSamplersOfLightKind(0, uniforms, samplers, true, true, true, true);
        }

        for (const sampler of ["shadowTexture0", "projectionLightTexture0", "iesLightTexture0", "lightDataTexture0", "tileMaskTexture0", "rectAreaLightEmissionTexture0"]) {
            expect(samplers.filter((entry) => entry === sampler)).toHaveLength(1);
        }
        expect(uniforms.filter((entry) => entry === "textureProjectionMatrix0")).toHaveLength(1);
        expect(uniforms.filter((entry) => entry === "iesLightMatrix0")).toHaveLength(1);
        expect(uniforms).toHaveLength(plainUniforms + 2);
    });

    it("adds no tile mask texture for a tile mask in a storage buffer", () => {
        const samplers: string[] = [];

        AddMissingUniformsAndSamplersOfLightKind(0, [], samplers, false, false, true, false, true);

        expect(samplers).toEqual(["lightDataTexture0"]);
    });
});

describe("PrepareDefinesForBones uniform-budget warning", () => {
    const makeSkinnedMesh = (boneCount: number, opts: { maxVertexUniformVectors?: number; isUsingTextureForMatrices?: boolean } = {}): AbstractMesh => {
        const { maxVertexUniformVectors = 16, isUsingTextureForMatrices = false } = opts;
        return {
            useBones: true,
            computeBonesUsingShaders: true,
            numBoneInfluencers: 4,
            skeleton: { name: "test", bones: new Array(boneCount).fill({}), isUsingTextureForMatrices },
            getScene: () => ({
                prePassRenderer: null,
                getEngine: () => ({ getCaps: () => ({ maxVertexUniformVectors }) }),
            }),
        } as unknown as AbstractMesh;
    };

    it("warns once per skeleton (deduped across calls) and recommends a bone texture on overflow", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const mesh = makeSkinnedMesh(30);
        PrepareDefinesForBones(mesh, { BONETEXTURE: false });
        PrepareDefinesForBones(mesh, { BONETEXTURE: false }); // same skeleton -> deduped, no second warn
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain("useTextureToStoreBoneMatrices");
        warn.mockRestore();
    });

    it("does not warn when bones are stored in a texture", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        PrepareDefinesForBones(makeSkinnedMesh(30, { isUsingTextureForMatrices: true }), { BONETEXTURE: false });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("does not warn for a small skeleton that comfortably fits", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        PrepareDefinesForBones(makeSkinnedMesh(1, { maxVertexUniformVectors: 256 }), { BONETEXTURE: false });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("flags a bone array that dominates the budget under multiview even when it would fit otherwise", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        // 30 bones -> 124 vectors: fits 256 outright, but exceeds 256/3 once multiview shrinks the budget.
        // MULTIVIEW is read from the defines (set by PrepareDefinesForFrameBoundValues, which materials
        // run before the attributes/bones prepare) — no camera/render-target access on this path.
        PrepareDefinesForBones(makeSkinnedMesh(30, { maxVertexUniformVectors: 256 }), { BONETEXTURE: false, MULTIVIEW: true });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain("multiview");
        warn.mockRestore();
    });

    it("re-evaluates when MULTIVIEW flips for a skeleton that fit in mono (the 2D -> XR transition)", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const mesh = makeSkinnedMesh(30, { maxVertexUniformVectors: 256 });
        // Mono: 124 vectors fit comfortably -> evaluated, no warn (and the signature is cached).
        PrepareDefinesForBones(mesh, { BONETEXTURE: false, MULTIVIEW: false });
        PrepareDefinesForBones(mesh, { BONETEXTURE: false, MULTIVIEW: false }); // same signature -> skipped
        expect(warn).not.toHaveBeenCalled();
        // Entering multiview changes the signature -> the budget re-evaluates and now warns.
        PrepareDefinesForBones(mesh, { BONETEXTURE: false, MULTIVIEW: true });
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});

describe("maxSimultaneousLights clamping against shader resource limits", () => {
    // One uniform buffer per light in the vertex stage, plus the scene, mesh, material and leftover buffers,
    // so a device reporting the WebGPU/D3D12 maximum of 12 supports 12 - 4 = 8 simultaneous lights.
    const webGpuLimit = 12;
    const supportedForWebGpu = 8;

    const makeScene = (maxUniformBuffersPerShaderStage?: number, supportsUniformBuffers = true, maxTexturesImageUnits?: number, isWebGPU = false): Scene => {
        // A single engine instance per scene: the warning is deduped per engine, so handing out a fresh
        // object on every getEngine() call would defeat it.
        const engine = { getCaps: () => ({ maxUniformBuffersPerShaderStage, maxTexturesImageUnits }), supportsUniformBuffers, isWebGPU };
        return {
            lightsEnabled: true,
            shadowsEnabled: false,
            activeCamera: null,
            getEngine: () => engine,
        } as unknown as Scene;
    };

    const makeWebGPUScene = () => makeScene(webGpuLimit, true, undefined, true);

    const spyOnWarn = () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        warn.mockClear();
        return warn;
    };

    const makeLight = (prepareLightSpecificDefines: (defines: any, lightIndex: number) => void = () => {}) =>
        ({
            prepareLightSpecificDefines,
            falloffType: 0,
            specular: { equalsFloats: () => true },
            shadowEnabled: false,
            getShadowGenerator: () => null,
            lightmapMode: 0,
            _bindLight: () => {},
        }) as any;

    const makeMesh = (lightCount: number, prepareLightSpecificDefines?: (defines: any, lightIndex: number) => void): AbstractMesh =>
        ({
            lightSources: new Array(lightCount).fill(null).map(() => makeLight(prepareLightSpecificDefines)),
            receiveShadows: false,
        }) as unknown as AbstractMesh;

    const makeMaterial = (textures: unknown[] = [], reflectionTexture?: unknown) => ({ getActiveTextures: () => textures, reflectionTexture }) as any;

    const makeDefines = () => ({ _areLightsDirty: true, _areTexturesDirty: false, _needNormals: false, rebuild: () => {} }) as any;

    it("reports the requested count unchanged on engines that do not report the limit", () => {
        // WebGL1 and native do not report a per-stage uniform buffer count, so nothing should be clamped.
        expect(GetSupportedSimultaneousLights(makeScene(undefined), 10)).toBe(10);
    });

    it("does not apply the uniform-buffer limit when uniform buffers are disabled", () => {
        expect(GetSupportedSimultaneousLights(makeScene(webGpuLimit, false), 10)).toBe(10);
    });

    it.each([
        ["WebGL2", false, 9],
        ["WebGPU", true, 8],
    ])("caps the generated defines on %s at the device budget", (_backend, isWebGPU, supported) => {
        const warn = spyOnWarn();
        const defines = makeDefines();
        const scene = makeScene(webGpuLimit, true, undefined, isWebGPU);
        const lightCount = 10;

        PrepareDefinesForLights(scene, makeMesh(lightCount), defines, true, lightCount);

        expect(GetSupportedSimultaneousLights(scene, lightCount)).toBe(supported);
        expect(defines["LIGHTCOUNT"]).toBe(supported);
        expect(defines["MAXLIGHTCOUNT"]).toBe(supported);
        expect(defines["LIGHT" + (supported - 1)]).toBe(true);
        expect(defines["LIGHT" + supported]).toBeFalsy();
        expect(String(warn.mock.calls[0][0])).toContain(`${lightCount + webGpuLimit - supported} uniform buffers`);
        warn.mockRestore();
    });

    it("leaves a request that already fits alone", () => {
        expect(GetSupportedSimultaneousLights(makeScene(webGpuLimit), 4)).toBe(4);
    });

    it("always keeps at least one light, even on an unusually low limit", () => {
        expect(GetSupportedSimultaneousLights(makeScene(2), 4)).toBe(1);
    });

    it("warns once, naming maxSimultaneousLights and the supported count", () => {
        const warn = spyOnWarn();
        const scene = makeWebGPUScene();
        PrepareDefinesForLights(scene, makeMesh(10), makeDefines(), true, 10);
        PrepareDefinesForLights(scene, makeMesh(10), makeDefines(), true, 10); // same engine and light count -> deduped
        expect(warn).toHaveBeenCalledTimes(1);
        const message = String(warn.mock.calls[0][0]);
        expect(message).toContain("maxSimultaneousLights");
        expect(message).toContain(String(supportedForWebGpu));
        warn.mockRestore();
    });

    it("reports the buffer cost of the lights in use, not of maxSimultaneousLights", () => {
        const warn = spyOnWarn();
        // A very high cap on a mesh with 10 lights costs 10 + 4 buffers, not 64 + 4.
        PrepareDefinesForLights(makeWebGPUScene(), makeMesh(10), makeDefines(), true, 64);
        expect(warn).toHaveBeenCalledTimes(1);
        const message = String(warn.mock.calls[0][0]);
        expect(message.toLowerCase()).toContain("the 10 lights affecting this mesh");
        expect(message).toContain("14 uniform buffers");
        expect(message).not.toContain("68 uniform buffers");
        warn.mockRestore();
    });

    it("does not warn when the clamp drops no light", () => {
        const warn = spyOnWarn();
        // maxSimultaneousLights is over the budget, but the mesh has few enough lights that the per-light
        // uniform buffers stay well within the limit, so there is nothing to report.
        PrepareDefinesForLights(makeScene(webGpuLimit), makeMesh(3), makeDefines(), true, 10);
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("does not warn on engines that do not report the limit", () => {
        const warn = spyOnWarn();
        const defines = makeDefines();
        PrepareDefinesForLights(makeScene(undefined), makeMesh(10), defines, true, 10);
        expect(warn).not.toHaveBeenCalled();
        expect(defines["LIGHTCOUNT"]).toBe(10);
        warn.mockRestore();
    });

    it("budgets light samplers against the effective material texture demand", () => {
        const warn = spyOnWarn();
        const mesh = makeMesh(12, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
        }) as any;
        mesh.material = makeMaterial(new Array(20).fill({}));
        const effectiveMaterial = makeMaterial(new Array(5).fill({}));
        const defines = makeDefines();

        PrepareDefinesForLights(makeScene(undefined, true, 16), mesh, defines, true, 32, false, effectiveMaterial);

        expect(defines["LIGHTCOUNT"]).toBe(11);
        expect(defines["LIGHT10"]).toBe(true);
        expect(defines["LIGHT11"]).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain("12 fragment texture units");
        expect(String(warn.mock.calls[0][0])).toContain("11 are available");
        warn.mockRestore();
    });

    it("budgets the first light preparation with PBR reflection, irradiance, BRDF and area-light samplers", () => {
        const mesh = makeMesh(4, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
            if (lightIndex === 0) {
                defines.AREALIGHTUSED = true;
            }
        });
        const defines = makeDefines();
        Object.assign(defines, {
            REFLECTION: true,
            LODBASEDMICROSFURACE: true,
            USEIRRADIANCEMAP: true,
            ENVIRONMENTBRDF: true,
        });

        PrepareDefinesForLights(makeScene(undefined, true, 8), mesh, defines, true, 4, false, makeMaterial());

        expect(defines["LIGHTCOUNT"]).toBe(3);
    });

    it("charges area-light LTC samplers before admitting the first area light", () => {
        const mesh = makeMesh(8, (defines, lightIndex) => {
            if (lightIndex < 7) {
                defines["IESLIGHTTEXTURE" + lightIndex] = true;
                defines["PROJECTEDLIGHTTEXTURE" + lightIndex] = true;
            } else {
                defines["AREALIGHT" + lightIndex] = true;
                defines.AREALIGHTUSED = true;
            }
        });
        const defines = makeDefines();
        const material = makeMaterial([{}]);

        PrepareDefinesForLights(makeScene(undefined, true, 15), mesh, defines, true, 8, false, material);

        expect(defines["LIGHTCOUNT"]).toBe(7);
        expect(defines.AREALIGHTUSED).toBe(false);
    });

    it("rejects an area light when its only sampler cost is two LTC units and just one unit is free", () => {
        const mesh = makeMesh(1, (defines) => {
            defines.AREALIGHTUSED = true;
        });
        const defines = makeDefines();

        PrepareDefinesForLights(makeScene(undefined, true, 16), mesh, defines, true, 1, false, makeMaterial(new Array(15).fill({})));

        expect(defines["LIGHTCOUNT"]).toBe(0);
        expect(defines.AREALIGHTUSED).toBe(false);
    });

    it("does not charge vertex-stage bone and morph textures against the fragment sampler budget", () => {
        const mesh = makeMesh(4, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
        });
        const defines = makeDefines();
        defines.BONETEXTURE = true;
        defines.MORPHTARGETS_TEXTURE = true;

        PrepareDefinesForLights(makeScene(undefined, true, 4), mesh, defines, true, 4);

        expect(defines["LIGHTCOUNT"]).toBe(4);
    });

    it("counts a StandardMaterial reflection map as one sampler", () => {
        const reflectionTexture = {};
        const material = makeMaterial([reflectionTexture, {}, {}, {}, {}], reflectionTexture);
        const mesh = makeMesh(4, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
        });
        const defines = makeDefines();
        defines.REFLECTION = true;

        PrepareDefinesForLights(makeScene(undefined, true, 8), mesh, defines, true, 4, false, material);

        expect(defines["LIGHTCOUNT"]).toBe(3);
    });

    it("recalculates the sampler budget when material textures are added or removed", () => {
        const textures: unknown[] = [];
        const material = { getActiveTextures: () => textures } as any;
        const mesh = makeMesh(10, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
        });
        const defines = makeDefines();
        const scene = makeScene(undefined, true, 8);

        PrepareDefinesForLights(scene, mesh, defines, true, 10, false, material);
        expect(defines["LIGHTCOUNT"]).toBe(8);

        textures.push(...new Array(6).fill({}));
        defines._areLightsDirty = false;
        defines._areTexturesDirty = true;
        PrepareDefinesForLights(scene, mesh, defines, true, 10, false, material);
        expect(defines["LIGHTCOUNT"]).toBe(2);

        textures.length = 0;
        defines._areLightsDirty = false;
        defines._areTexturesDirty = true;
        PrepareDefinesForLights(scene, mesh, defines, true, 10, false, material);
        expect(defines["LIGHTCOUNT"]).toBe(8);
    });

    it("recalculates the light budget when only OIT toggles", () => {
        const scene = makeScene(undefined, false, 2);
        scene.useOrderIndependentTransparency = true;
        const mesh = makeMesh(1, (defines) => {
            defines.IESLIGHTTEXTURE0 = true;
        });
        const defines = new MaterialDefines();

        for (const needsAlphaBlending of [false, true, false]) {
            PrepareDefinesForOIT(scene, defines, needsAlphaBlending);
            PrepareDefinesForLights(scene, mesh, defines, true, 1);
            expect(defines["LIGHTCOUNT"]).toBe(needsAlphaBlending ? 0 : 1);
            defines.markAsProcessed();
        }
    });

    it("recalculates the light budget when material color grading uses the last unit", () => {
        const scene = makeScene(undefined, false, 1);
        const mesh = makeMesh(1, (defines) => {
            defines.IESLIGHTTEXTURE0 = true;
        });
        const defines = makeDefines();
        PrepareDefinesForLights(scene, mesh, defines, true, 1);
        expect(defines["LIGHTCOUNT"]).toBe(1);

        defines._areLightsDirty = false;
        defines._areImageProcessingDirty = true;
        defines.COLORGRADING = true;
        PrepareDefinesForLights(scene, mesh, defines, true, 1);

        expect(defines["LIGHTCOUNT"]).toBe(0);
    });

    it("keeps the accepted clustered container's layout when rejecting a second container", () => {
        const scene = makeScene(undefined, false, 2);
        const mesh = makeMesh(2, (defines, lightIndex) => {
            defines["CLUSTLIGHT" + lightIndex] = true;
            defines.CLUSTLIGHT_BATCH = lightIndex ? 8 : 4;
            defines.CLUSTLIGHT_SLICES = lightIndex ? 16 : 8;
        });
        const defines = makeDefines();

        PrepareDefinesForLights(scene, mesh, defines, true, 2);

        expect(defines["LIGHTCOUNT"]).toBe(1);
        expect(defines.CLUSTLIGHT1).toBe(false);
        expect(defines.CLUSTLIGHT_BATCH).toBe(4);
        expect(defines.CLUSTLIGHT_SLICES).toBe(8);
    });

    it("counts multiple per-light samplers and does not limit lights without sampler demand", () => {
        const scene = makeScene(undefined, true, 16);
        const twoSamplersPerLight = makeMesh(12, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
            defines["PROJECTEDLIGHTTEXTURE" + lightIndex] = true;
        });
        const twoSamplerDefines = makeDefines();
        PrepareDefinesForLights(scene, twoSamplersPerLight, twoSamplerDefines, true, 32);
        expect(twoSamplerDefines["LIGHTCOUNT"]).toBe(8);

        const noSamplerDefines = makeDefines();
        PrepareDefinesForLights(scene, makeMesh(12), noSamplerDefines, true, 32, false, makeMaterial(new Array(17).fill({})));
        expect(noSamplerDefines["LIGHTCOUNT"]).toBe(12);
    });

    it.each([
        ["projected and IES spot", ["PROJECTEDLIGHTTEXTURE", "IESLIGHTTEXTURE"]],
        ["textured area", ["RECTAREALIGHTEMISSIONTEXTURE"]],
    ])("clears the samplers when a %s light's slot is reused by a point light", (_lightType, textureDefines) => {
        const scene = makeScene(undefined, false, 2);
        const mesh = makeMesh(1, (defines) => {
            for (const textureDefine of textureDefines) {
                defines[textureDefine + 0] = true;
            }
        });
        const defines = makeDefines();
        const textures: unknown[] = [];
        const material = makeMaterial(textures);
        PrepareDefinesForLights(scene, mesh, defines, true, 1, false, material);
        expect(defines["LIGHTCOUNT"]).toBe(1);
        for (const textureDefine of textureDefines) {
            expect(defines[textureDefine + 0]).toBe(true);
        }

        textures.push({}, {});
        mesh.lightSources[0] = makeLight((pointDefines) => {
            pointDefines.POINTLIGHT0 = true;
        });
        PrepareDefinesForLights(scene, mesh, defines, true, 1, false, material);

        expect(defines["LIGHTCOUNT"]).toBe(1);
        expect(defines.POINTLIGHT0).toBe(true);
        for (const textureDefine of textureDefines) {
            expect(defines[textureDefine + 0]).toBe(false);
        }
    });

    const addShadow = (mesh: AbstractMesh, lightIndex: number, cascadedPcss = false) => {
        mesh.lightSources[lightIndex].shadowEnabled = true;
        vi.spyOn(mesh.lightSources[lightIndex], "getShadowGenerator").mockImplementation(
            () =>
                ({
                    getShadowMap: () => ({ renderList: [mesh] }),
                    prepareDefines: (defines, index) => {
                        defines["SHADOW" + index] = true;
                        defines["SHADOWPCSS" + index] = cascadedPcss;
                        defines["SHADOWCSM" + index] = cascadedPcss;
                    },
                }) as ReturnType<AbstractMesh["lightSources"][number]["getShadowGenerator"]>
        );
    };

    it.each([16, 17])("keeps eight two-sampler lights with %i units and only adds their shadow if it fits", (limit) => {
        const scene = makeScene(undefined, false, limit);
        scene.shadowsEnabled = true;
        const mesh = makeMesh(8, (defines, lightIndex) => {
            defines["IESLIGHTTEXTURE" + lightIndex] = true;
            defines["PROJECTEDLIGHTTEXTURE" + lightIndex] = true;
        });
        mesh.receiveShadows = true;
        addShadow(mesh, 0);
        const defines = makeDefines();

        PrepareDefinesForLights(scene, mesh, defines, true, 8);

        expect(defines["LIGHTCOUNT"]).toBe(8);
        expect(defines.SHADOW0).toBe(limit === 17);
        expect(defines.SHADOWS).toBe(limit === 17);
    });

    it("skips a cascaded PCSS shadow that does not fit and keeps a later one-sampler shadow", () => {
        const scene = makeScene(undefined, false, 1);
        scene.shadowsEnabled = true;
        const mesh = makeMesh(2);
        mesh.receiveShadows = true;
        addShadow(mesh, 0, true);
        addShadow(mesh, 1);
        const defines = makeDefines();

        PrepareDefinesForLights(scene, mesh, defines, true, 2);

        expect(defines["LIGHTCOUNT"]).toBe(2);
        expect(defines.SHADOW0).toBe(false);
        expect(defines.SHADOWPCSS0).toBe(false);
        expect(defines.SHADOWCSM0).toBe(false);
        expect(defines.SHADOW1).toBe(true);
        expect(defines.SHADOWS).toBe(true);
    });

    it("binds every light the material asked for, leaving the clamp to the defines", () => {
        const mesh = makeMesh(10);
        const bound: number[] = [];
        for (const light of mesh.lightSources) {
            light._bindLight = (index: number) => bound.push(index);
        }
        BindLights(makeScene(webGpuLimit), mesh, {} as any, { SPECULARTERM: false }, 10);
        // Binding is deliberately left unclamped: only PrepareDefinesForLights knows the shader was built for
        // fewer lights, and Effect.bindUniformBuffer ignores a Light{X} buffer the effect does not declare, so
        // the extra binds are no-ops rather than errors. Keeping this hot path free of a capability lookup
        // matters more than the handful of redundant buffer updates.
        expect(bound).toHaveLength(10);
    });

    it("waits for textures only in the supported light slots", () => {
        const scene = makeScene(webGpuLimit);
        const mesh = makeMesh(10);
        for (const light of mesh.lightSources) {
            light.areLightTexturesReady = () => true;
        }
        const notReady = vi.fn(() => false);
        mesh.lightSources[9].areLightTexturesReady = notReady;
        expect(AreLightsTexturesReady(scene, mesh, 10)).toBe(true);
        expect(notReady).not.toHaveBeenCalled();

        mesh.lightSources[8].areLightTexturesReady = notReady;
        expect(AreLightsTexturesReady(scene, mesh, 10)).toBe(false);
        expect(notReady).toHaveBeenCalledOnce();
    });

    it("gates readiness on the lights the shader has slots for, and on no others", () => {
        const mesh = makeMesh(3);
        for (const light of mesh.lightSources) {
            light._isReady = () => true;
        }
        mesh.lightSources[2]._isReady = () => false;
        // The third light is past the cap of two, so the shader leaves it out.
        expect(AreLightsReady(makeScene(undefined), mesh, 2)).toBe(true);
        expect(AreLightsReady(makeScene(undefined), mesh, 3)).toBe(false);
        expect(AreLightsReady(makeScene(undefined), mesh, 3, true)).toBe(true);
    });

    it("gates readiness only on the lights within the uniform buffer budget, as PrepareDefinesForLights does", () => {
        // Nine lights requested with room for eight: the shader leaves the ninth out, so it can't block the mesh.
        const mesh = makeMesh(9);
        for (const light of mesh.lightSources) {
            light._isReady = () => true;
            light.areLightTexturesReady = () => true;
        }
        mesh.lightSources[8]._isReady = () => false;
        const scene = makeWebGPUScene();
        expect(GetSupportedSimultaneousLights(scene, 9)).toBe(8);
        expect(AreLightsReady(scene, mesh, 9)).toBe(true);
        mesh.lightSources[7]._isReady = () => false;
        expect(AreLightsReady(scene, mesh, 9)).toBe(false);
    });
});

describe("PrepareAttributesForInstances", () => {
    const previousWorld = ["previousWorld0", "previousWorld1", "previousWorld2", "previousWorld3"];
    const attribsFor = (defines: Record<string, boolean>): string[] => {
        const attribs: string[] = [];
        PrepareAttributesForInstances(attribs, defines as unknown as MaterialDefines);
        return attribs;
    };

    it("adds the previous world matrices for the velocity prepass", () => {
        expect(attribsFor({ INSTANCES: true, PREPASS_VELOCITY: true })).toEqual(expect.arrayContaining(previousWorld));
    });

    it("adds the previous world matrices for the linear velocity prepass used by TAA reprojection", () => {
        expect(attribsFor({ INSTANCES: true, PREPASS_VELOCITY_LINEAR: true })).toEqual(expect.arrayContaining(previousWorld));
        expect(attribsFor({ THIN_INSTANCES: true, PREPASS_VELOCITY_LINEAR: true })).toEqual(expect.arrayContaining(previousWorld));
    });

    it("adds only the world matrices without a velocity prepass", () => {
        const attribs = attribsFor({ INSTANCES: true });
        expect(attribs).toEqual(["world0", "world1", "world2", "world3"]);
    });
});
