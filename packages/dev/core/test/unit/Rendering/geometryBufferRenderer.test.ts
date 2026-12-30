import { describe, expect, it, vi } from "vitest";
import { BakedVertexAnimationManager } from "core/BakedVertexAnimation/bakedVertexAnimationManager";
import { Bone } from "core/Bones/bone";
import { Skeleton } from "core/Bones/skeleton";
import { Buffer, VertexBuffer } from "core/Buffers/buffer";
import "core/Buffers/buffer.align";
import { DataBuffer } from "core/Buffers/dataBuffer";
import { FreeCamera } from "core/Cameras/freeCamera";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { Constants } from "core/Engines/constants";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { Initialize, Process } from "core/Engines/Processors/shaderProcessor";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { ShaderStore } from "core/Engines/shaderStore";
import { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorWGSL } from "core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { Effect } from "core/Materials/effect";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type MultiRenderTarget } from "core/Materials/Textures/multiRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { GetColorAttachmentBytesPerSample } from "core/Materials/Textures/textureHelper.functions";
import { Plane } from "core/Maths/math.plane";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import { type SubMesh } from "core/Meshes/subMesh";
import { Logger } from "core/Misc/logger";
import { SmartArray } from "core/Misc/smartArray";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { SSRRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import "core/Rendering/geometryBufferRendererSceneComponent";
import { Scene } from "core/scene";
import "core/Shaders/geometry.fragment";
import "core/Shaders/geometry.vertex";
import { geometryPixelShaderWGSL } from "core/ShadersWGSL/geometry.fragment";
import { geometryVertexShaderWGSL } from "core/ShadersWGSL/geometry.vertex";

function mockMultipleRenderTargets(engine: NullEngine) {
    engine.getCaps().maxDrawBuffers = 8;
    engine.getCaps().drawBuffersExtension = true;
    vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
    // As the WebGL engine does: the color textures, then the sampleable depth texture, which its source tells apart.
    return vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
        const target = new RenderTargetWrapper(true, false, size, engine);
        const textures = Array.from({ length: options.textureCount }, () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget));
        if (options.generateDepthTexture) {
            textures.push(new InternalTexture(engine, InternalTextureSource.Depth));
        }
        target.setTextures(textures);
        return target;
    });
}

describe("GeometryBufferRenderer color outputs", () => {
    it("counts optional color outputs but not the sampleable depth attachment", async () => {
        const engine = new NullEngine();
        mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        try {
            const mesh = CreateBox("box", {}, scene);
            mesh.material = new StandardMaterial("material", scene);
            for (const colors of [2, 3, 8, 2]) {
                renderer.enableObjectId = false;
                renderer.enableVelocity = colors >= 3;
                renderer.enablePosition = colors === 8;
                renderer.enableReflectivity = colors === 8;
                renderer.enableScreenspaceDepth = colors === 8;
                renderer.enableIrradiance = colors === 8;
                renderer.enableObjectId = colors === 8;
                const target = renderer.getGBuffer();
                expect(target.count).toBe(colors);
                expect(target.textures).toHaveLength(colors + 1);
                await vi.waitFor(() => expect(renderer.isReady(mesh.subMeshes[0], false)).toBe(true));
                expect(mesh.subMeshes[0].effect!.defines.split("\n")).toContain(`#define SCENE_MRT_COUNT ${colors}`);
            }
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("rebuilds the Z of a two-channel normal map in tangent space, as the material does, and follows the texture swapped", async () => {
        const engine = new NullEngine();
        mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        try {
            const mesh = CreateBox("box", {}, scene);
            const material = new StandardMaterial("material", scene);
            mesh.material = material;
            const textureOf = (format: number) => {
                const texture = new BaseTexture(scene);
                const internalTexture = new InternalTexture(engine, InternalTextureSource.Raw);
                internalTexture.format = format;
                internalTexture.isReady = true;
                texture._texture = internalTexture;
                return texture;
            };
            const rgba = textureOf(Constants.TEXTUREFORMAT_RGBA);
            const sequence: [BaseTexture, boolean][] = [
                [rgba, false],
                [textureOf(Constants.TEXTUREFORMAT_RG), true],
                [rgba, false],
                [textureOf(Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2), true],
            ];
            const twoChannelDefined = async () => {
                await vi.waitFor(() => expect(renderer.isReady(mesh.subMeshes[0], false)).toBe(true));
                const defines = mesh.subMeshes[0].effect!.defines.split("\n");
                expect(defines).toContain("#define BUMP");
                return defines.includes("#define BUMP_TWOCHANNEL");
            };
            for (const [texture, twoChannel] of sequence) {
                material.bumpTexture = texture;
                expect(await twoChannelDefined()).toBe(twoChannel);
            }
            // An object space normal has no sign to rebuild Z from.
            material.bumpTexture = textureOf(Constants.TEXTUREFORMAT_RG);
            material.useObjectSpaceNormalMap = true;
            expect(await twoChannelDefined()).toBe(false);
            material.useObjectSpaceNormalMap = false;
            expect(await twoChannelDefined()).toBe(true);
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    const restoreLostContext = (target: MultiRenderTarget) => {
        target.renderTarget!._rebuild();
        target._rebuild(true);
    };
    it.each<{ change: string; slot: number; disposePrevious?: boolean; then?: (target: MultiRenderTarget) => void }>([
        { change: "replacing the first color texture", slot: 0 },
        { change: "replacing the last color texture", slot: 7 },
        { change: "replacing a color texture without disposing the previous one", slot: 3, disposePrevious: false },
        // The texture list of the wrapper only: the generic wrapper binds no depth attachment, and the resize and restore cases replace colors.
        { change: "replacing the depth texture", slot: 8 },
        { change: "replacing a color texture, then resizing", slot: 3, then: (target) => target.resize({ width: 64, height: 32 }) },
        { change: "replacing a color texture, then restoring a lost context", slot: 3, then: restoreLostContext },
        { change: "replacing the last color texture, then restoring a lost context", slot: 7, then: restoreLostContext },
    ])("keeps eight color outputs at the draw-buffer limit after $change", async ({ slot, disposePrevious, then }) => {
        const engine = new NullEngine();
        const createTarget = mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        try {
            const mesh = CreateBox("box", {}, scene);
            mesh.material = new StandardMaterial("material", scene);
            const expectColorOutputs = async (colors: number) => {
                // The last target the engine was asked for, and the one in use: the color attachments, then the sampleable depth texture.
                // Nine colors and no depth texture would fill as many slots, over the draw-buffer limit.
                expect(createTarget.mock.lastCall![1]).toMatchObject({ textureCount: colors, generateDepthTexture: true });
                const depth = [InternalTextureSource.Depth];
                expect(renderer.getGBuffer().renderTarget!.textures!.map((texture) => texture.source)).toEqual([
                    ...Array(colors).fill(InternalTextureSource.MultiRenderTarget),
                    ...depth,
                ]);
                expect(renderer.getGBuffer().textures).toHaveLength(colors + 1);
                await vi.waitFor(() => expect(renderer.isReady(mesh.subMeshes[0], false)).toBe(true));
                expect(mesh.subMeshes[0].effect!.defines.split("\n")).toContain(`#define SCENE_MRT_COUNT ${colors}`);
            };
            renderer.enableVelocity = true;
            renderer.enablePosition = true;
            renderer.enableReflectivity = true;
            renderer.enableScreenspaceDepth = true;
            renderer.enableIrradiance = true;
            renderer.enableObjectId = true;
            await expectColorOutputs(8);

            const target = renderer.getGBuffer();
            const replacement = new InternalTexture(engine, slot === 8 ? InternalTextureSource.Depth : InternalTextureSource.MultiRenderTarget);
            target.setInternalTexture(replacement, slot, disposePrevious);
            // The replacement is in the slot before anything is rebuilt: the source alone cannot tell it from the texture it replaced.
            expect(target.renderTarget!.textures![slot]).toBe(replacement);
            const requests = createTarget.mock.calls.length;
            then?.(target);
            expect(createTarget).toHaveBeenCalledTimes(requests + (then ? 1 : 0));
            await expectColorOutputs(8);

            // Toggling a buffer builds a new target each time.
            renderer.enableObjectId = false;
            await expectColorOutputs(7);
            renderer.enableObjectId = true;
            await expectColorOutputs(8);
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });
});

describe("GeometryBufferRenderer color bytes per sample", () => {
    const {
        TEXTURETYPE_FLOAT: Float,
        TEXTURETYPE_HALF_FLOAT: Half,
        TEXTURETYPE_UNSIGNED_BYTE: Byte,
        TEXTUREFORMAT_R: R,
        TEXTUREFORMAT_RG: RG,
        TEXTUREFORMAT_RGBA: RGBA,
    } = Constants;

    it.each<{ name: string; textures: number[][]; bytes: number }>([
        {
            name: "no padding",
            textures: [
                [Float, RGBA],
                [Half, RGBA],
                [Half, RG],
                [Float, R],
            ],
            bytes: 32,
        },
        {
            name: "a 32 bit component after a 16 bit one",
            textures: [
                [Half, R],
                [Float, R],
            ],
            bytes: 8,
        },
        {
            name: "8 bytes for rgba8unorm, 1 for r8uint",
            textures: [
                [Byte, RGBA],
                [Byte, Constants.TEXTUREFORMAT_RED_INTEGER],
                [Half, R],
            ],
            bytes: 12,
        },
        {
            name: "8 bytes aligned on 4 for the packed types",
            textures: [
                [Byte, R],
                [Constants.TEXTURETYPE_UNSIGNED_INT_2_10_10_10_REV, RGBA],
                [Constants.TEXTURETYPE_UNSIGNED_INT_10F_11F_11F_REV, RGBA],
            ],
            bytes: 20,
        },
        {
            name: "4 bytes for rgba8uint",
            textures: [[Byte, Constants.TEXTUREFORMAT_RGBA_INTEGER]],
            bytes: 4,
        },
    ])("counts $name", ({ textures, bytes }) => {
        expect(
            GetColorAttachmentBytesPerSample(
                textures.map((texture) => texture[0]),
                textures.map((texture) => texture[1])
            )
        ).toBe(bytes);
    });

    const createScene = (limit?: number) => {
        const engine = new NullEngine();
        const createTarget = mockMultipleRenderTargets(engine);
        Object.assign(engine.getCaps(), {
            textureFloat: true,
            textureFloatLinearFiltering: true,
            texelFetch: true,
            maxColorAttachmentBytesPerSample: limit,
        });
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        // The color textures of the last target the engine was asked for, in the names of the WebGPU formats
        const formats = () => {
            const options = createTarget.mock.lastCall![1];
            return options.types!.map((type, i) => {
                const channels = options.formats![i] === R ? "r" : options.formats![i] === RG ? "rg" : "rgba";
                return channels + (type === Float ? "32f" : type === Half ? "16f" : "8");
            });
        };
        return { engine, scene, camera, createTarget, formats };
    };

    // What IblShadowsRenderPipeline asks of the geometry buffer
    const enableForIblShadows = (scene: Scene) => {
        const nearest = (textureType: number, textureFormat: number) => ({ textureType, textureFormat, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE });
        const renderer = scene.enableGeometryBufferRenderer(undefined, Constants.TEXTUREFORMAT_DEPTH32_FLOAT, {
            [GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE]: nearest(Float, R),
            [GeometryBufferRenderer.VELOCITY_LINEAR_TEXTURE_TYPE]: nearest(Half, RG),
            [GeometryBufferRenderer.POSITION_TEXTURE_TYPE]: nearest(Half, RGBA),
            [GeometryBufferRenderer.NORMAL_TEXTURE_TYPE]: nearest(Half, RGBA),
        })!;
        renderer.enableScreenspaceDepth = true;
        renderer.enableVelocityLinear = true;
        renderer.enablePosition = true;
        renderer.enableNormal = true;
    };
    const enableForSsr = (scene: Scene, useScreenspaceDepth = false) => new SSRRenderingPipeline("ssr", scene, [scene.activeCamera!], true, undefined, useScreenspaceDepth);
    const enablePositionAndVelocity = (scene: Scene) => {
        scene.geometryBufferRenderer!.enablePosition = true;
        scene.geometryBufferRenderer!.enableVelocity = true;
    };

    // In the order of the targets: depth, normal, position, velocity, linear velocity, reflectivity, screen space depth
    it.each<{ name: string; limit?: number; setup: Array<(scene: Scene) => void>; expected: string }>([
        { name: "SSR, position, velocity", setup: [enableForSsr, enablePositionAndVelocity], expected: "rgba32f rgba32f rgba32f rgba32f rgba32f" },
        { name: "SSR, IBL shadows", limit: 128, setup: [enableForSsr, enableForIblShadows], expected: "rgba32f rgba32f rgba16f rg16f rgba32f r32f" },
        { name: "SSR, IBL shadows", limit: 64, setup: [enableForSsr, enableForIblShadows], expected: "rgba32f rgba32f rgba16f rg16f rgba32f r32f" },
        { name: "IBL shadows, SSR", limit: 64, setup: [enableForIblShadows, enableForSsr], expected: "rgba32f rgba16f rgba16f rg16f rgba32f" },
        {
            name: "SSR with screen space depth, IBL shadows",
            limit: 64,
            setup: [(scene) => enableForSsr(scene, true), enableForIblShadows],
            expected: "rgba32f rgba16f rg16f rgba32f rgba32f",
        },
        { name: "SSR, position, velocity", limit: 64, setup: [enableForSsr, enablePositionAndVelocity], expected: "r32f rgba16f rgba32f rgba16f rgba16f" },
        { name: "SSR", limit: 32, setup: [enableForSsr], expected: "r32f rgba16f rgba16f" },
        { name: "IBL shadows", limit: 32, setup: [enableForIblShadows], expected: "r32f rgba16f rgba16f rg16f r32f" },
        { name: "IBL shadows, SSR", limit: 32, setup: [enableForIblShadows, enableForSsr], expected: "r32f rgba16f rgba16f rg16f rgba16f" },
        {
            name: "IBL shadows, SSR with screen space depth",
            limit: 32,
            setup: [enableForIblShadows, (scene) => enableForSsr(scene, true)],
            expected: "rgba16f rgba16f rg16f rgba16f r32f",
        },
        {
            name: "IBL shadows, SSR, a new SSR with screen space depth",
            limit: 32,
            setup: [enableForIblShadows, enableForSsr, (scene) => enableForSsr(scene, true)],
            expected: "rgba16f rgba16f rg16f rgba16f r32f",
        },
        {
            name: "IBL shadows, SSR with screen space depth, a new SSR",
            limit: 32,
            setup: [enableForIblShadows, (scene) => enableForSsr(scene, true), enableForSsr],
            expected: "r32f rgba16f rgba16f rg16f rgba16f",
        },
        {
            name: "SSR, position",
            limit: 32,
            setup: [enableForSsr, (scene) => (scene.geometryBufferRenderer!.enablePosition = true)],
            expected: "r32f rgba16f rgba16f rgba16f",
        },
    ])("renders $name at a limit of $limit", ({ limit, setup, expected }) => {
        const { engine, scene, formats } = createScene(limit);
        try {
            setup.forEach((step) => step(scene));
            expect(formats().join(" ")).toBe(expected);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("throws when the textures do not fit with the smallest formats", () => {
        const { engine, scene } = createScene(32);
        try {
            enableForSsr(scene);
            expect(() => enableForIblShadows(scene)).toThrow(/36 bytes per sample.*at most 32/);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    const outputs = {
        enableDepth: GeometryBufferRenderer.DEPTH_TEXTURE_TYPE,
        enableNormal: GeometryBufferRenderer.NORMAL_TEXTURE_TYPE,
        enablePosition: GeometryBufferRenderer.POSITION_TEXTURE_TYPE,
        enableVelocity: GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE,
        enableVelocityLinear: GeometryBufferRenderer.VELOCITY_LINEAR_TEXTURE_TYPE,
        enableReflectivity: GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE,
        enableScreenspaceDepth: GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE,
        enableIrradiance: GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE,
        enableObjectId: GeometryBufferRenderer.OBJECT_ID_TEXTURE_TYPE,
        enableMeshBlendingTag: GeometryBufferRenderer.MESH_BLEND_TAG_TEXTURE_TYPE,
    };
    type Output = keyof typeof outputs;

    describe.each([
        { name: "bytes per sample", limit: 32, maxDrawBuffers: 8 },
        { name: "color attachments", limit: undefined, maxDrawBuffers: 4 },
    ])("at the limit of $name", ({ name, limit, maxDrawBuffers }) => {
        it.each(Object.keys(outputs) as Output[])("stays unchanged when %s does not fit", (output) => {
            const { engine, scene, createTarget } = createScene(limit);
            engine.getCaps().maxDrawBuffers = maxDrawBuffers;
            // The tags need WebGPU or WebGL2
            vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(true);
            try {
                const renderer = scene.enableGeometryBufferRenderer()!;
                renderer.enableDepth = false;
                renderer.enableNormal = false;
                // Four textures of 8 bytes
                const others = (["enableNormal", "enablePosition", "enableVelocity", "enableReflectivity", "enableIrradiance"] as Output[]).filter((o) => o !== output).slice(0, 4);
                others.forEach((other) => (renderer[other] = true));

                const state = () => (Object.keys(outputs) as Output[]).map((o) => [o, renderer[o], renderer.getTextureIndex(outputs[o])]);
                const before = state();
                const target = renderer.getGBuffer();
                const requests = createTarget.mock.calls.length;
                expect(() => (renderer[output] = true)).toThrow(name);
                expect(state()).toEqual(before);
                expect(renderer.getGBuffer()).toBe(target);
                expect(target.renderTarget).not.toBeNull();
                expect(createTarget).toHaveBeenCalledTimes(requests);

                // It fits in the place of another one
                renderer[others[3]] = false;
                renderer[output] = true;
                expect(renderer.getGBuffer().renderTarget).not.toBeNull();
                expect(createTarget.mock.lastCall![1].textureCount).toBe(4);
            } finally {
                scene.dispose();
                engine.dispose();
            }
        });
    });

    it("keeps the formats requested later for the textures it does not have, without changing the caller's object", () => {
        const { engine, scene, formats } = createScene();
        try {
            const request = { textureType: Half, textureFormat: RGBA };
            const first = { [GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE]: request };
            const renderer = scene.enableGeometryBufferRenderer(1, undefined, first)!;
            renderer.enablePosition = true;
            scene.enableGeometryBufferRenderer(1, undefined, {
                // the renderer has a depth and a position texture, and was asked for the velocity one
                [GeometryBufferRenderer.DEPTH_TEXTURE_TYPE]: request,
                [GeometryBufferRenderer.POSITION_TEXTURE_TYPE]: request,
                [GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE]: { textureType: Byte, textureFormat: RGBA },
                [GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE]: request,
            });
            renderer.enableVelocity = true;
            renderer.enableReflectivity = true;
            // depth, normal, position, velocity, reflectivity
            expect(formats().join(" ")).toBe("rgba32f rgba32f rgba32f rgba16f rgba16f");
            expect(Object.keys(first)).toEqual([String(GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE)]);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it.each([
        { name: "takes the depth format asked later", depthFormat: undefined, expected: Constants.TEXTUREFORMAT_DEPTH32_FLOAT, targets: 2 },
        { name: "keeps the depth format it was created with", depthFormat: Constants.TEXTUREFORMAT_DEPTH16, expected: Constants.TEXTUREFORMAT_DEPTH16, targets: 1 },
    ])("$name", ({ depthFormat, expected, targets }) => {
        const { engine, scene, createTarget } = createScene();
        try {
            scene.enableGeometryBufferRenderer(1, depthFormat);
            scene.enableGeometryBufferRenderer(1, Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
            scene.enableGeometryBufferRenderer();
            expect(createTarget).toHaveBeenCalledTimes(targets);
            expect(createTarget.mock.lastCall![1].depthTextureFormat).toBe(expected);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps the target of the prepass when a depth format is asked later, and uses the format once unlinked", () => {
        const { engine, scene, createTarget } = createScene();
        try {
            const renderer = scene.enableGeometryBufferRenderer()!;
            renderer._linkPrePassRenderer(null!);
            const target = renderer.getGBuffer();
            scene.enableGeometryBufferRenderer(1, Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
            expect(renderer.getGBuffer()).toBe(target);
            renderer._unlinkPrePassRenderer();
            expect(createTarget.mock.lastCall![1].depthTextureFormat).toBe(Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });
});

describe("GeometryBufferRenderer baked vertex animation", () => {
    it("selects the VAT shader variant and uses per-instance settings only for instanced draws", async () => {
        const engine = new NullEngine();
        mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);

        try {
            scene.setTransformMatrix(Matrix.Identity(), Matrix.Identity());
            renderer.enableVelocity = true;
            const mesh = CreateBox("VAT mesh", {}, scene);
            mesh.material = new StandardMaterial("VAT material", scene);
            mesh.skeleton = new Skeleton("VAT skeleton", "vat", scene);
            new Bone("root", mesh.skeleton);
            mesh.numBoneInfluencers = 1;
            const indices = new Float32Array(mesh.getTotalVertices() * 4);
            const weights = new Float32Array(indices.length);
            for (let i = 0; i < weights.length; i += 4) {
                weights[i] = 1;
            }
            mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, indices);
            mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
            const subMesh = mesh.subMeshes[0];
            const manager = new BakedVertexAnimationManager(scene);
            mesh.bakedVertexAnimationManager = manager;
            const texture = new BaseTexture(scene);
            vi.spyOn(texture, "getSize").mockReturnValue({ width: 4, height: 8 });
            manager.texture = texture;
            manager.setAnimationParameters(0, 7, 2, 30);

            const createEffect = vi.spyOn(engine, "createEffect");
            await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
            const vatEffect = expect.objectContaining({
                defines: expect.stringContaining("#define BAKED_VERTEX_ANIMATION_TEXTURE"),
                uniformsNames: expect.arrayContaining(["bakedVertexAnimationTime", "bakedVertexAnimationSettings", "bakedVertexAnimationTextureSizeInverted"]),
                samplers: expect.arrayContaining(["bakedVertexAnimationTexture"]),
            });
            expect(createEffect).toHaveBeenLastCalledWith("geometry", vatEffect, engine);
            expect(subMesh.effect!.defines).not.toContain("BONES_VELOCITY_ENABLED");
            expect(subMesh.effect!.getAttributesNames()).not.toContain("bakedVertexAnimationSettingsInstanced");

            expect(renderer.isReady(subMesh, true)).toBe(true);
            expect(createEffect).toHaveBeenLastCalledWith("geometry", vatEffect, engine);
            expect(subMesh.effect!.getAttributesNames()).toContain("bakedVertexAnimationSettingsInstanced");

            const bind = vi.spyOn(manager, "bind");
            const setTime = vi.spyOn(Effect.prototype, "setFloat");
            const setSize = vi.spyOn(Effect.prototype, "setFloat2");
            const setTexture = vi.spyOn(Effect.prototype, "setTexture").mockImplementation(() => {});
            const setSettings = vi.spyOn(Effect.prototype, "setVector4");
            const draw = vi.spyOn(mesh, "_processRendering").mockImplementation(() => {});
            const thinInstances = vi.spyOn(mesh, "hasThinInstances", "get").mockReturnValue(false);
            engine.getCaps().instancedArrays = true;
            const opaque = new SmartArray<SubMesh>(1);
            const empty = new SmartArray<SubMesh>(0);
            opaque.push(subMesh);
            const render = () => renderer.getGBuffer().customRenderFunction(opaque, empty, empty, empty);

            manager.time = 0.25;
            render();
            expect(bind).toHaveBeenLastCalledWith(subMesh.effect, false);
            expect(setTime).toHaveBeenCalledWith("bakedVertexAnimationTime", 0.25);
            expect(setSize).toHaveBeenCalledWith("bakedVertexAnimationTextureSizeInverted", 0.25, 0.125);
            expect(setTexture).toHaveBeenCalledWith("bakedVertexAnimationTexture", texture);
            expect(setSettings).toHaveBeenCalledWith("bakedVertexAnimationSettings", manager.animationParameters);

            thinInstances.mockReturnValue(true);
            manager.time = 0.5;
            setTexture.mockClear();
            setSettings.mockClear();
            render();
            expect(bind).toHaveBeenLastCalledWith(subMesh.effect, true);
            expect(setTime).toHaveBeenCalledWith("bakedVertexAnimationTime", 0.5);
            expect(setTexture).toHaveBeenCalledWith("bakedVertexAnimationTexture", texture);
            expect(setSettings).not.toHaveBeenCalledWith("bakedVertexAnimationSettings", expect.anything());

            manager.isEnabled = false;
            thinInstances.mockReturnValue(false);
            render();
            expect(draw).toHaveBeenCalledTimes(3);
            expect(bind).toHaveBeenCalledTimes(2);
            expect(renderer.isReady(subMesh, false)).toBe(true);
            expect(subMesh.effect!.defines).not.toContain("BAKED_VERTEX_ANIMATION_TEXTURE");
            expect(subMesh.effect!.defines).toContain("BONES_VELOCITY_ENABLED");
        } finally {
            vi.restoreAllMocks();
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it.each(["VELOCITY", "VELOCITY_LINEAR"])("writes both WebGPU vertex outputs with VAT and %s", (velocity) => {
        const options: _IProcessingOptions = {
            defines: [`#define ${velocity}`, "#define BAKED_VERTEX_ANIMATION_TEXTURE", "#define NUM_BONE_INFLUENCERS 1"],
            indexParameters: { maxSimultaneousMorphTargets: 0 },
            isFragment: false,
            shouldUseHighPrecisionShader: true,
            processor: new WebGPUShaderProcessorWGSL(),
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore: ShaderStore.IncludesShadersStoreWGSL,
            version: "100",
            platformName: "WEBGPU",
            processingContext: new WebGPUShaderProcessingContext(ShaderLanguage.WGSL),
            isNDCHalfZRange: true,
            useReverseDepthBuffer: false,
        };
        let code = "";
        Initialize(options);
        Process(geometryVertexShaderWGSL.shader, options, (processedCode) => (code = processedCode));
        expect(code).toMatch(/vertexOutputs\.vCurrentPosition\s*=\s*scene\.viewProjection/);
        expect(code).toMatch(/vertexOutputs\.vPreviousPosition\s*=\s*uniforms\.previousViewProjection/);
    });
});

describe("GeometryBufferRenderer object IDs", () => {
    it("rejects object IDs when linked to the PrePassRenderer", async () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            renderer._linkPrePassRenderer(null!);

            expect(() => {
                renderer.enableObjectId = true;
            }).toThrow("GeometryBufferRenderer: object ID textures are not supported when linked to the PrePassRenderer");
            expect(renderer.enableObjectId).toBe(false);
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("rejects PrePass linking after object IDs are enabled", async () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            vi.spyOn(renderer as any, "_createRenderTargets").mockImplementation(() => {});
            renderer.enableObjectId = true;

            expect(() => renderer._linkPrePassRenderer(null!)).toThrow("object ID and mesh-blending tag textures are not supported");
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });
});

describe("GeometryBufferRenderer sizing", () => {
    it("uses integer physical dimensions for ratio-based targets", async () => {
        const engine = new NullEngine();
        let renderWidth = 1001;
        let renderHeight = 601;
        vi.spyOn(engine, "getRenderWidth").mockImplementation(() => renderWidth);
        vi.spyOn(engine, "getRenderHeight").mockImplementation(() => renderHeight);
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene, 0.5);
        await Promise.resolve();

        try {
            expect((renderer as any)._getRenderTargetDimensions()).toEqual({ width: 500, height: 300 });

            renderWidth = 1003;
            renderHeight = 603;

            expect((renderer as any)._getRenderTargetDimensions()).toEqual({ width: 501, height: 301 });

            const explicitRenderer = new GeometryBufferRenderer(scene, { width: 100.75, height: 50.25 });
            try {
                expect((explicitRenderer as any)._getRenderTargetDimensions()).toEqual({ width: 100, height: 50 });
            } finally {
                explicitRenderer.dispose();
            }
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("sizes the G-buffer from active camera or rig camera outputRenderTarget instead of offscreen canvas", () => {
        const engine = new NullEngine({ renderWidth: 76, renderHeight: 76, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const head = new FreeCamera("head", Vector3.Zero(), scene);
        const leftEye = new FreeCamera("leftEye", Vector3.Zero(), scene);
        head._rigCameras.push(leftEye);
        scene.activeCamera = head;

        try {
            // Active camera has outputRenderTarget (e.g. multiview XR projection layer)
            head.outputRenderTarget = new RenderTargetTexture("headOutput", { width: 2000, height: 1800 }, scene);
            const gbrHead = new GeometryBufferRenderer(scene, 0.5);
            expect(gbrHead.getGBuffer().getRenderWidth()).toBe(1000);
            expect(gbrHead.getGBuffer().getRenderHeight()).toBe(900);
            gbrHead.dispose();

            // Active camera has null outputRenderTarget, rig camera holds per-eye outputRenderTarget
            head.outputRenderTarget = null;
            leftEye.outputRenderTarget = new RenderTargetTexture("eyeOutput", { width: 1600, height: 1400 }, scene);
            const gbrRig = new GeometryBufferRenderer(scene, 0.5);
            expect(gbrRig.getGBuffer().getRenderWidth()).toBe(800);
            expect(gbrRig.getGBuffer().getRenderHeight()).toBe(700);
            gbrRig.dispose();
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("synchronizes an existing ratio-based G-buffer before rendering when eye outputRenderTarget is assigned and removed without canvas resize", () => {
        const engine = new NullEngine({ renderWidth: 76, renderHeight: 76, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        mockMultipleRenderTargets(engine);
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation((rt, _isCube, onBeforeUnbind) => {
            engine.unBindFramebuffer(rt, true, onBeforeUnbind);
        });
        const bindSpy = vi.spyOn(engine, "bindFramebuffer");
        const scene = new Scene(engine);
        const head = new FreeCamera("head", Vector3.Zero(), scene);
        const leftEye = new FreeCamera("leftEye", Vector3.Zero(), scene);
        head._rigCameras.push(leftEye);
        scene.activeCamera = head;

        const renderer = new GeometryBufferRenderer(scene, 0.5);
        const explicitRenderer = new GeometryBufferRenderer(scene, { width: 100, height: 50 });

        try {
            const gBuffer = renderer.getGBuffer();
            const resizeSpy = vi.spyOn(gBuffer, "resize");
            const explicitResizeSpy = vi.spyOn(explicitRenderer.getGBuffer(), "resize");

            // Created before XR starts: sized from the 76x76 canvas.
            expect(gBuffer.getRenderWidth()).toBe(38);
            expect(gBuffer.getRenderHeight()).toBe(38);

            // Rendering with unchanged dimensions does not rebuild.
            gBuffer.render();
            expect(resizeSpy).not.toHaveBeenCalled();
            expect(bindSpy.mock.lastCall![0]).toMatchObject({ width: 38, height: 38 });

            // XR assigns a 1600x1400 eye output target without firing engine.onResizeObservable.
            leftEye.outputRenderTarget = new RenderTargetTexture("eyeOutput", { width: 1600, height: 1400 }, scene);
            gBuffer.render();
            expect(resizeSpy).toHaveBeenCalledTimes(1);
            expect(gBuffer.getRenderWidth()).toBe(800);
            expect(gBuffer.getRenderHeight()).toBe(700);
            expect(bindSpy.mock.lastCall![0]).toMatchObject({ width: 800, height: 700 });

            // Subsequent render at the same eye size does not rebuild again.
            gBuffer.render();
            expect(resizeSpy).toHaveBeenCalledTimes(1);

            // Fixed-dimension G-buffer ignores camera outputRenderTarget changes.
            explicitRenderer.getGBuffer().render();
            expect(explicitResizeSpy).not.toHaveBeenCalled();
            expect(explicitRenderer.getGBuffer().getRenderWidth()).toBe(100);
            expect(explicitRenderer.getGBuffer().getRenderHeight()).toBe(50);

            // XR ends and removes the eye output target without resizing the canvas.
            leftEye.outputRenderTarget.dispose();
            leftEye.outputRenderTarget = null;
            gBuffer.render();
            expect(resizeSpy).toHaveBeenCalledTimes(2);
            expect(gBuffer.getRenderWidth()).toBe(38);
            expect(gBuffer.getRenderHeight()).toBe(38);
            expect(bindSpy.mock.lastCall![0]).toMatchObject({ width: 38, height: 38 });

            // Steady-state render back on canvas does not rebuild.
            const getDimensionsSpy = vi.spyOn(renderer as any, "_getRenderTargetDimensions");
            gBuffer.render();
            gBuffer.render();
            expect(resizeSpy).toHaveBeenCalledTimes(2);
            expect(getDimensionsSpy).toHaveBeenCalledTimes(2);
            // Both unchanged-size checks reuse the same scratch dimensions object without allocating a new one.
            expect(getDimensionsSpy.mock.calls[0][0]).toBeDefined();
            expect(getDimensionsSpy.mock.calls[0][0]).toBe(getDimensionsSpy.mock.calls[1][0]);
            expect(getDimensionsSpy.mock.results[0].value).toBe(getDimensionsSpy.mock.calls[0][0]);
            expect(getDimensionsSpy.mock.results[1].value).toBe(getDimensionsSpy.mock.calls[0][0]);
            // Resize calls received distinct owned size objects (never aliasing the scratch object).
            expect(resizeSpy.mock.calls[0][0]).not.toBe(getDimensionsSpy.mock.calls[0][0]);
            expect(resizeSpy.mock.calls[1][0]).not.toBe(getDimensionsSpy.mock.calls[0][0]);
            expect(resizeSpy.mock.calls[0][0]).not.toBe(resizeSpy.mock.calls[1][0]);
        } finally {
            explicitRenderer.dispose();
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });
});

describe("GeometryBufferRenderer mesh-blending tags", () => {
    it("configures a final, nearest-sampled R8UI attachment on WebGL2", async () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            engine._webGLVersion = 2;
            engine.getCaps().drawBuffersExtension = true;
            engine.getCaps().maxDrawBuffers = 8;
            engine.getCaps().blendParametersPerTarget = true;
            vi.spyOn(renderer as any, "_createRenderTargets").mockImplementation(() => {});
            renderer.enableMeshBlendingTag = true;

            const [count, names, formats] = (renderer as any)._assignRenderTargetIndices();
            const index = renderer.getTextureIndex(GeometryBufferRenderer.MESH_BLEND_TAG_TEXTURE_TYPE);
            expect(index).toBe(count - 1);
            expect(names[index]).toBe("gBuffer_MeshBlendTag");
            expect(formats[index]).toEqual({
                textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
                textureFormat: Constants.TEXTUREFORMAT_RED_INTEGER,
                samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            });
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("rejects unsupported backends, multisampling, and PrePass linking", async () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            engine.getCaps().drawBuffersExtension = true;
            engine.getCaps().maxDrawBuffers = 8;
            expect(() => {
                renderer.enableMeshBlendingTag = true;
            }).toThrow("mesh-blending tag textures require WebGL2 or WebGPU");

            engine._webGLVersion = 2;
            engine.getCaps().blendParametersPerTarget = true;
            renderer.samples = 2;
            expect(() => {
                renderer.enableMeshBlendingTag = true;
            }).toThrow("mesh-blending tag textures require samples to be 1");

            renderer.samples = 1;
            renderer._linkPrePassRenderer(null!);
            expect(() => {
                renderer.enableMeshBlendingTag = true;
            }).toThrow("mesh-blending tag textures are not supported when linked to the PrePassRenderer");
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("rejects Native when the runtime does not support mesh blending", async () => {
        const engine = new NullEngine();
        engine._webGLVersion = 2;
        (engine as any)._shaderPlatformName = "NATIVE";
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            expect(() => {
                renderer.enableMeshBlendingTag = true;
            }).toThrow("mesh-blending tag textures require WebGL2 or WebGPU");
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("allows transparent mesh-blending tags on Native without per-target blend parameters", async () => {
        const engine = new NullEngine();
        (engine as any)._shaderPlatformName = "NATIVE";
        engine._features.supportMeshBlending = true;
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            vi.spyOn(renderer as any, "_createRenderTargets").mockImplementation(() => {});
            expect(() => {
                renderer.enableMeshBlendingTag = true;
                renderer.renderTransparentMeshes = true;
            }).not.toThrow();
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("requires per-target blend parameters for transparent mesh-blending tags on WebGL2", async () => {
        const engine = new NullEngine();
        engine._webGLVersion = 2;
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            expect(() => {
                renderer.enableMeshBlendingTag = true;
            }).toThrow("transparent mesh-blending tags require per-target blend parameters");

            renderer.renderTransparentMeshes = false;
            vi.spyOn(renderer as any, "_createRenderTargets").mockImplementation(() => {});
            expect(() => {
                renderer.enableMeshBlendingTag = true;
            }).not.toThrow();
            expect(() => {
                renderer.renderTransparentMeshes = true;
            }).toThrow("transparent mesh-blending tags require per-target blend parameters");
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });

    it("rejects PrePass linking after the tag attachment is enabled", async () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            engine._webGLVersion = 2;
            engine.getCaps().blendParametersPerTarget = true;
            vi.spyOn(renderer as any, "_createRenderTargets").mockImplementation(() => {});
            renderer.enableMeshBlendingTag = true;

            expect(() => renderer._linkPrePassRenderer(null!)).toThrow("mesh-blending tag textures are not supported when linked to the PrePassRenderer");
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("rebuilds only its own targets when the tag output is disabled", async () => {
        const engine = new NullEngine();
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        await Promise.resolve();

        try {
            engine._webGLVersion = 2;
            engine.getCaps().blendParametersPerTarget = true;
            const createRenderTargetsSpy = vi.spyOn(renderer as any, "_createRenderTargets").mockImplementation(() => {});
            renderer.enableMeshBlendingTag = true;
            renderer.enableMeshBlendingTag = true;
            renderer.enableMeshBlendingTag = false;
            renderer.enableMeshBlendingTag = false;

            expect(createRenderTargetsSpy).toHaveBeenCalledTimes(2);
            expect(renderer.enableMeshBlendingTag).toBe(false);
            expect(renderer.getTextureIndex(GeometryBufferRenderer.MESH_BLEND_TAG_TEXTURE_TYPE)).toBe(-1);
        } finally {
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    });
});

describe("GeometryBufferRenderer scene dispose", () => {
    it("is disposed with its scene, so the engine's resize observer no longer holds the scene", async () => {
        const engine = new NullEngine();
        mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const resizeObservers = engine.onResizeObservable.observers.length;
        const renderer = scene.enableGeometryBufferRenderer()!;
        const dispose = vi.spyOn(renderer, "dispose");

        scene.dispose();
        await new Promise((resolve) => setTimeout(resolve)); // Observable.remove() unregisters on the next tick

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(scene.geometryBufferRenderer).toBeNull();
        expect(engine.onResizeObservable.observers.length).toBe(resizeObservers);
        engine.dispose();
    });
});

describe("GeometryBufferRenderer micro-surface texture", () => {
    // Renders, with the geometry buffer's reflectivity, a box whose PBRMaterial derives its glossiness from its reflectivity
    // texture's color and scales it with a micro-surface texture on the box's third UV set.
    async function withMicroSurfaceAsync(
        test: (context: { engine: NullEngine; scene: Scene; renderer: GeometryBufferRenderer; material: PBRMaterial; subMesh: SubMesh }) => Promise<void>
    ) {
        const engine = new NullEngine();
        mockMultipleRenderTargets(engine);
        const scene = new Scene(engine);
        const renderer = new GeometryBufferRenderer(scene);
        try {
            scene.setTransformMatrix(Matrix.Identity(), Matrix.Identity());
            renderer.enableReflectivity = true;
            const mesh = CreateBox("box", {}, scene);
            mesh.setVerticesData(VertexBuffer.UV3Kind, mesh.getVerticesData(VertexBuffer.UVKind)!);
            const material = new PBRMaterial("material", scene);
            material.reflectivityTexture = new BaseTexture(scene);
            material.useAutoMicroSurfaceFromReflectivityMap = true;
            material.microSurfaceTexture = new BaseTexture(scene);
            material.microSurfaceTexture.coordinatesIndex = 2;
            mesh.material = material;
            await test({ engine, scene, renderer, material, subMesh: mesh.subMeshes[0] });
        } finally {
            vi.restoreAllMocks();
            renderer.dispose();
            scene.dispose();
            engine.dispose();
        }
    }

    // The glossiness sources of the effect isReady builds: the automatic micro-surface, and the micro-surface texture's UV set.
    async function getSourcesAsync(renderer: GeometryBufferRenderer, subMesh: SubMesh, useInstances = false) {
        await vi.waitFor(() => expect(renderer.isReady(subMesh, useInstances)).toBe(true));
        const defines = subMesh.effect!.defines.split("\n");
        return {
            automatic: defines.includes("#define MICROSURFACEAUTOMATIC"),
            map: defines.find((define) => define.startsWith("#define MICROSURFACEMAP_UV"))?.slice("#define MICROSURFACEMAP_".length) ?? null,
            attributes: subMesh.effect!.getAttributesNames(),
        };
    }

    it("leaves out a texture whose UV set doesn't fit within the vertex attributes, and doesn't bind it", async () => {
        await withMicroSurfaceAsync(async ({ engine, renderer, material, subMesh }) => {
            const fitting = await getSourcesAsync(renderer, subMesh);
            expect(fitting).toMatchObject({ automatic: true, map: "UV3" });
            expect(fitting.attributes).toContain(VertexBuffer.UV3Kind);

            // The texture is bound only while the effect samples it.
            const setTexture = vi.spyOn(Effect.prototype, "setTexture").mockImplementation(() => {});
            vi.spyOn(subMesh.getMesh() as any, "_processRendering").mockImplementation(() => {});
            const opaque = new SmartArray<SubMesh>(1);
            const empty = new SmartArray<SubMesh>(0);
            opaque.push(subMesh);
            const bindsMicroSurfaceTexture = () => {
                setTexture.mockClear();
                renderer.getGBuffer().customRenderFunction(opaque, empty, empty, empty);
                return setTexture.mock.calls.some(([name]) => name === "microSurfaceSampler");
            };
            expect(bindsMicroSurfaceTexture()).toBe(true);

            // The other attributes fill the engine's vertex attributes: the third UV set doesn't fit any more.
            engine.getCaps().maxVertexAttribs = fitting.attributes.length - 1;
            const full = await getSourcesAsync(renderer, subMesh);
            expect(full).toMatchObject({ automatic: true, map: null });
            expect(full.attributes).toEqual(fitting.attributes.filter((attribute) => attribute !== VertexBuffer.UV3Kind));
            expect(bindsMicroSurfaceTexture()).toBe(false);

            // A texture on the first UV set adds no attribute.
            material.microSurfaceTexture!.coordinatesIndex = 0;
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ automatic: true, map: "UV1", attributes: full.attributes });

            // Back on the third UV set, with room for it again.
            material.microSurfaceTexture!.coordinatesIndex = 2;
            engine.getCaps().maxVertexAttribs = fitting.attributes.length;
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ automatic: true, map: "UV3", attributes: fitting.attributes });
            expect(bindsMicroSurfaceTexture()).toBe(true);
        });
    });

    it("leaves out a texture whose UV set doesn't fit within WebGPU's vertex buffers, as its render pipelines group the attributes", async () => {
        await withMicroSurfaceAsync(async ({ engine, renderer, subMesh }) => {
            // The box has its positions, normals, first and third UV sets in buffers of their own, and its instances bring the
            // current and previous world matrices, each from a buffer of its own: six vertex buffers.
            renderer.enableVelocity = true;
            const mesh = subMesh.getRenderingMesh();
            const limits = { maxVertexBuffers: 6, maxVertexBufferArrayStride: 2048 };
            const isWebGPU = vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(true);
            Object.defineProperty(engine, "currentLimits", { value: limits, configurable: true });
            // Each data buffer stands for a GPU buffer of its own.
            vi.spyOn(DataBuffer.prototype, "underlyingResource", "get").mockImplementation(function (this: DataBuffer) {
                return this;
            });

            const fitting = await getSourcesAsync(renderer, subMesh, true);
            expect(fitting.map).toBe("UV3");
            // The third UV set follows the first, ahead of the instances' attributes.
            expect(fitting.attributes.slice(0, 4)).toEqual([VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.UVKind, VertexBuffer.UV3Kind]);
            expect(fitting.attributes).toContain("previousWorld3");

            // One vertex buffer less: the third UV set doesn't fit any more, though the vertex attributes have room for it.
            limits.maxVertexBuffers = 5;
            expect(fitting.attributes.length).toBeLessThan(engine.getCaps().maxVertexAttribs);
            const full = await getSourcesAsync(renderer, subMesh, true);
            expect(full.map).toBeNull();
            expect(full.attributes).toEqual(fitting.attributes.filter((attribute) => attribute !== VertexBuffer.UV3Kind));

            // With the first and third UV sets interleaved in one buffer, WebGPU reads them with one vertex buffer, and the third
            // fits again.
            const uvs = mesh.getVerticesData(VertexBuffer.UVKind)!;
            const interleaved = new Float32Array(uvs.length * 2);
            for (let index = 0; index < uvs.length; index += 2) {
                interleaved.set([uvs[index], uvs[index + 1], uvs[index], uvs[index + 1]], index * 2);
            }
            const buffer = new Buffer(engine, interleaved, false, 4);
            mesh.setVerticesBuffer(buffer.createVertexBuffer(VertexBuffer.UVKind, 0, 2));
            mesh.setVerticesBuffer(buffer.createVertexBuffer(VertexBuffer.UV3Kind, 2, 2));
            expect(await getSourcesAsync(renderer, subMesh, true)).toMatchObject({ map: "UV3", attributes: fitting.attributes });

            // An instanced buffer registered for the third UV set replaces the interleaved one when the mesh is bound, in a buffer
            // of its own: the third UV set doesn't fit any more, whether the instances have allocated that buffer or not.
            mesh.registerInstancedBuffer(VertexBuffer.UV3Kind, 2);
            expect(await getSourcesAsync(renderer, subMesh, true)).toMatchObject({ map: null, attributes: full.attributes });
            mesh._userInstancedBuffersStorage.vertexBuffers[VertexBuffer.UV3Kind]?.dispose();
            mesh._userInstancedBuffersStorage.vertexBuffers[VertexBuffer.UV3Kind] = null;
            expect(await getSourcesAsync(renderer, subMesh, true)).toMatchObject({ map: null, attributes: full.attributes });

            // Back in buffers of their own, it doesn't.
            mesh.setVerticesData(VertexBuffer.UVKind, uvs);
            mesh.setVerticesData(VertexBuffer.UV3Kind, uvs);
            expect(await getSourcesAsync(renderer, subMesh, true)).toMatchObject({ map: null, attributes: full.attributes });

            // Without the instances' buffers, it fits.
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ map: "UV3" });

            // WebGL has no limit on vertex buffers.
            isWebGPU.mockReturnValue(false);
            expect(await getSourcesAsync(renderer, subMesh, true)).toMatchObject({ map: "UV3", attributes: fitting.attributes });
        });
    });

    it("adds a texture's UV set after the mesh's other attributes where, next to the first UV set, it would split a WebGPU vertex buffer", async () => {
        await withMicroSurfaceAsync(async ({ engine, scene, renderer, subMesh }) => {
            renderer.enableVelocity = true;
            const mesh = subMesh.getRenderingMesh();
            const limits = { maxVertexBuffers: 8, maxVertexBufferArrayStride: 2048 };
            const isWebGPU = vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(true);
            // The limits a readiness check reads: the vertex attributes' before placing the third UV set, and the vertex buffers'
            // for each place it tries.
            const caps = engine.getCaps();
            let maxVertexAttribs = caps.maxVertexAttribs;
            const readMaxVertexAttribs = vi.fn(() => maxVertexAttribs);
            Object.defineProperty(caps, "maxVertexAttribs", { get: readMaxVertexAttribs, set: (value: number) => (maxVertexAttribs = value), configurable: true });
            const readLimits = vi.fn(() => limits);
            Object.defineProperty(engine, "currentLimits", { get: readLimits, configurable: true });
            const getChecks = () => {
                readMaxVertexAttribs.mockClear();
                readLimits.mockClear();
                expect(renderer.isReady(subMesh, true)).toBe(true);
                return { vertexAttributes: readMaxVertexAttribs.mock.calls.length, vertexBuffers: readLimits.mock.calls.length };
            };
            // Each data buffer stands for a GPU buffer of its own.
            vi.spyOn(DataBuffer.prototype, "underlyingResource", "get").mockImplementation(function (this: DataBuffer) {
                return this;
            });
            // The box is skinned, with its first UV set and its bone indices interleaved in one buffer, and its bone weights and third
            // UV set in buffers of their own.
            mesh.skeleton = new Skeleton("skeleton", "skeleton", scene);
            new Bone("root", mesh.skeleton);
            const vertexCount = mesh.getTotalVertices();
            const uvs = mesh.getVerticesData(VertexBuffer.UVKind)!;
            const interleaved = new Float32Array(vertexCount * 6);
            const weights = new Float32Array(vertexCount * 4);
            for (let index = 0; index < vertexCount; index++) {
                interleaved.set([uvs[index * 2], uvs[index * 2 + 1]], index * 6);
                weights[index * 4] = 1;
            }
            const buffer = new Buffer(engine, interleaved, false, 6);
            mesh.setVerticesBuffer(buffer.createVertexBuffer(VertexBuffer.UVKind, 0, 2));
            mesh.setVerticesBuffer(buffer.createVertexBuffer(VertexBuffer.MatricesIndicesKind, 2, 4));
            mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
            const instanceAttributes = ["world0", "world1", "world2", "world3", "previousWorld0", "previousWorld1", "previousWorld2", "previousWorld3"];
            const withoutUV3 = [VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.UVKind, VertexBuffer.MatricesIndicesKind, VertexBuffer.MatricesWeightsKind];
            const getEffectAsync = async () => {
                const sources = await getSourcesAsync(renderer, subMesh, true);
                const defines = subMesh.effect!.defines.split("\n");
                return { ...sources, effect: subMesh.effect!, index: defines.find((define) => define.startsWith("#define MICROSURFACEMAP_ATTRIBUTE ")) ?? null };
            };

            // Next to the first UV set, the third splits the buffer it shares with the bone indices: eight vertex buffers.
            const next = await getEffectAsync();
            expect(next).toMatchObject({ map: "UV3", index: "#define MICROSURFACEMAP_ATTRIBUTE 3" });
            expect(next.attributes).toEqual([...withoutUV3.slice(0, 3), VertexBuffer.UV3Kind, ...withoutUV3.slice(3), ...instanceAttributes]);
            expect(getChecks()).toEqual({ vertexAttributes: 1, vertexBuffers: 1 });

            // With seven, it goes after the bone weights, which doesn't split it, in an effect of its own.
            limits.maxVertexBuffers = 7;
            const after = await getEffectAsync();
            expect(after).toMatchObject({ map: "UV3", index: "#define MICROSURFACEMAP_ATTRIBUTE 5" });
            expect(after.attributes).toEqual([...withoutUV3, VertexBuffer.UV3Kind, ...instanceAttributes]);
            expect(after.effect).not.toBe(next.effect);
            expect(getChecks()).toEqual({ vertexAttributes: 1, vertexBuffers: 2 });

            // Each order keeps its own effect as the limit changes back and forth.
            limits.maxVertexBuffers = 8;
            expect((await getEffectAsync()).effect).toBe(next.effect);
            limits.maxVertexBuffers = 7;
            expect((await getEffectAsync()).effect).toBe(after.effect);

            // With six, it fits in neither place.
            limits.maxVertexBuffers = 6;
            const neither = await getEffectAsync();
            expect(neither).toMatchObject({ map: null, index: null, attributes: [...withoutUV3, ...instanceAttributes] });
            expect(getChecks()).toEqual({ vertexAttributes: 1, vertexBuffers: 2 });
            limits.maxVertexBuffers = 7;
            expect((await getEffectAsync()).effect).toBe(after.effect);

            // When the other attributes fill the vertex attributes, it fits in neither place either, which one check of the
            // vertex attributes tells, without counting the vertex buffers.
            const attributeLimit = caps.maxVertexAttribs;
            caps.maxVertexAttribs = withoutUV3.length + instanceAttributes.length;
            expect((await getEffectAsync()).effect).toBe(neither.effect);
            expect(getChecks()).toEqual({ vertexAttributes: 1, vertexBuffers: 0 });
            caps.maxVertexAttribs = attributeLimit;
            expect((await getEffectAsync()).effect).toBe(after.effect);

            // WebGL has no limit on vertex buffers: the third UV set stays next to the first.
            limits.maxVertexBuffers = 6;
            isWebGPU.mockReturnValue(false);
            expect((await getEffectAsync()).effect).toBe(next.effect);
            expect(getChecks()).toEqual({ vertexAttributes: 1, vertexBuffers: 0 });
            caps.maxVertexAttribs = withoutUV3.length + instanceAttributes.length;
            expect(await getEffectAsync()).toMatchObject({ map: null, index: null, attributes: [...withoutUV3, ...instanceAttributes] });
            expect(getChecks()).toEqual({ vertexAttributes: 1, vertexBuffers: 0 });
        });
    });

    it("leaves out a texture whose UV set doesn't fit after the morph targets' attributes, without reporting it as an error", async () => {
        await withMicroSurfaceAsync(async ({ engine, scene, renderer, subMesh }) => {
            // Positions, normals, the first two UV sets and six position and normal morph targets fill the 16 vertex attributes.
            const mesh = subMesh.getRenderingMesh();
            mesh.setVerticesData(VertexBuffer.UV2Kind, mesh.getVerticesData(VertexBuffer.UVKind)!);
            const manager = new MorphTargetManager(scene);
            manager.useTextureToStoreTargets = false;
            for (let index = 0; index < 6; index++) {
                const target = new MorphTarget(`target${index}`, 0.5, scene);
                target.setPositions(mesh.getVerticesData(VertexBuffer.PositionKind));
                target.setNormals(mesh.getVerticesData(VertexBuffer.NormalKind));
                manager.addTarget(target);
            }
            mesh.morphTargetManager = manager;
            engine.getCaps().maxVertexAttribs = 16;
            const error = vi.spyOn(Logger, "Error");

            const sources = await getSourcesAsync(renderer, subMesh);
            expect(sources.map).toBeNull();
            expect(sources.attributes).toHaveLength(16);
            expect(sources.attributes).toEqual(expect.arrayContaining([VertexBuffer.UV2Kind, "position5", "normal5"]));
            expect(sources.attributes).not.toContain(VertexBuffer.UV3Kind);
            expect(error).not.toHaveBeenCalled();

            // With room for it, the third UV set is kept.
            engine.getCaps().maxVertexAttribs = 17;
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ map: "UV3" });
            expect(error).not.toHaveBeenCalled();
        });
    });

    it("declares in the WebGPU vertex shader only the varyings the fragment shader reads", async () => {
        await withMicroSurfaceAsync(async ({ renderer, material, subMesh }) => {
            // A normal-mapped specular-glossiness material, with its glossiness from a micro-surface texture, rendered with the
            // velocity and two clip planes: the varyings, with the fragment shader's front-facing input, fill WebGPU's default
            // limit of 16 inter-stage variables.
            renderer.enableVelocity = true;
            material.bumpTexture = new BaseTexture(material.getScene());
            material.microSurfaceTexture!.coordinatesIndex = 0;
            material.clipPlane = new Plane(0, 1, 0, 0);
            material.clipPlane2 = new Plane(1, 0, 0, 0);
            await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
            const defines = subMesh.effect!.defines;
            for (const define of ["BUMP", "SPECULARGLOSSINESSTEXTURE", "MICROSURFACEMAP", "VELOCITY", "CLIPPLANE", "CLIPPLANE2"]) {
                expect(defines.split("\n")).toContain(`#define ${define}`);
            }

            const processor = new WebGPUShaderProcessorWGSL();
            const declared = { vertex: [] as string[], fragment: [] as string[] };
            const processVarying = processor.varyingProcessor.bind(processor);
            processor.varyingProcessor = (varying, isFragment, preProcessors) => {
                const name = /varying\s+(\w+)/.exec(varying)?.[1];
                if (name) {
                    declared[isFragment ? "fragment" : "vertex"].push(name);
                }
                return processVarying(varying, isFragment, preProcessors);
            };
            const processingContext = new WebGPUShaderProcessingContext(ShaderLanguage.WGSL);
            for (const [shader, isFragment] of [
                [geometryVertexShaderWGSL.shader, false],
                [geometryPixelShaderWGSL.shader, true],
            ] as const) {
                const options: _IProcessingOptions = {
                    defines: defines.split("\n"),
                    indexParameters: { maxSimultaneousMorphTargets: 0 },
                    isFragment,
                    shouldUseHighPrecisionShader: true,
                    processor,
                    supportsUniformBuffers: true,
                    shadersRepository: "",
                    includesShadersStore: ShaderStore.IncludesShadersStoreWGSL,
                    version: "100",
                    platformName: "WEBGPU",
                    processingContext,
                    isNDCHalfZRange: true,
                    useReverseDepthBuffer: false,
                };
                Initialize(options);
                Process(shader, options, () => {});
            }
            expect(declared.vertex.filter((name) => !declared.fragment.includes(name))).toEqual([]);
            expect(declared.vertex.length + 1).toBeLessThanOrEqual(16);
        });
    });

    it("leaves out the textures' glossiness where PBRMaterial breaks their repetition", async () => {
        await withMicroSurfaceAsync(async ({ engine, renderer, material, subMesh }) => {
            material.microSurfaceTexture!.coordinatesIndex = 0;
            const version = vi.spyOn(engine, "version", "get").mockReturnValue(2);
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ automatic: true, map: "UV1" });

            material.textureRepetitionMode = Constants.TEXTURE_REPETITION_NOISE_BLEND;
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ automatic: false, map: null });

            // On WebGL 1, PBRMaterial samples the textures without repetition breaking.
            version.mockReturnValue(1);
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ automatic: true, map: "UV1" });

            version.mockReturnValue(2);
            material.textureRepetitionMode = Constants.TEXTURE_REPETITION_NONE;
            expect(await getSourcesAsync(renderer, subMesh)).toMatchObject({ automatic: true, map: "UV1" });
        });
    });
});
