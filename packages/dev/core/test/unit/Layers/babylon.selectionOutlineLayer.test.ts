import { describe, it, expect, beforeEach, afterEach, vi, onTestFinished } from "vitest";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { GlowLayer } from "core/Layers/glowLayer";
import { SelectionOutlineLayer } from "core/Layers/selectionOutlineLayer";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { type SubMesh } from "core/Meshes/subMesh";
import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { type Effect } from "core/Materials/effect";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { VertexBuffer } from "core/Buffers/buffer";
import { Effect as EffectClass } from "core/Materials/effect";
import { FreeCamera } from "core/Cameras/freeCamera";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Constants } from "core/Engines/constants";
import { Color3 } from "core/Maths/math.color";
import { Logger } from "core/Misc/logger";
import { ThinSelectionOutlineLayer } from "core/Layers/thinSelectionOutlineLayer";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { ShaderStore } from "core/Engines/shaderStore";
import { ThinNativeEngine } from "core/Engines/thinNativeEngine";

import "core/Engines/AbstractEngine/abstractEngine.states";
import "core/Engines/AbstractEngine/abstractEngine.alpha";
import "core/Layers/effectLayerSceneComponent";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";

describe("SelectionOutlineLayer", () => {
    let engine: Engine;
    let scene: Scene;

    type ThinSelectionOutlineLayerInternals = {
        bindTexturesForCompose: (effect: Effect) => void;
        _createMergeEffect: () => Effect;
        _renderSubMesh: (subMesh: SubMesh) => void;
    };

    const getThinLayer = (layer: SelectionOutlineLayer) => {
        return (layer as unknown as { _thinEffectLayer: ThinSelectionOutlineLayerInternals })._thinEffectLayer;
    };

    const bindTexturesForCompose = (layer: SelectionOutlineLayer) => {
        const bindings: Record<string, unknown> = {};
        const effect = {
            setTexture: (name: string, texture: unknown) => {
                bindings[name] = texture;
            },
        };
        const thinLayer = getThinLayer(layer);

        thinLayer.bindTexturesForCompose(effect as unknown as Effect);

        return bindings;
    };

    const getMergeEffectOptions = (layer: SelectionOutlineLayer) => {
        const createEffect = vi.spyOn(engine, "createEffect").mockReturnValue({} as Effect);
        getThinLayer(layer)._createMergeEffect();
        const options = createEffect.mock.calls[createEffect.mock.calls.length - 1][1] as unknown as {
            defines: string;
            uniformsNames: string[];
            samplers: string[];
        };
        createEffect.mockRestore();

        return options;
    };

    const createAlphaTestMaterial = (coordinatesIndex = 0) => {
        const material = new PBRMaterial("alphaTestMaterial", scene);
        const texture = new Texture("alphaTexture.jpg", scene);
        texture.hasAlpha = true;
        texture.coordinatesIndex = coordinatesIndex;
        material.albedoTexture = texture;
        material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;

        return material;
    };

    const getSelectionDefines = (layer: SelectionOutlineLayer, subMesh: SubMesh) => {
        vi.spyOn(engine, "createEffect").mockReturnValue({ dispose: vi.fn(), getEngine: () => engine, isReady: () => true } as unknown as Effect);
        layer.isReady(subMesh, false);

        return subMesh._getDrawWrapper(undefined, true)?.defines as string;
    };

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        new ArcRotateCamera("camera", 0, 0, 10, Vector3.Zero(), scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("should not create a depth renderer when no meshes are selected", () => {
        new SelectionOutlineLayer("outline", scene);

        // The depth renderer should not be created eagerly
        expect(scene._depthRenderer).toBeUndefined();
    });

    it("should enable rendering only after a selection is added", () => {
        const layer = new SelectionOutlineLayer("outline", scene);
        const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);

        // Before adding any selection, no depth renderer and shouldRender is false
        expect(scene._depthRenderer).toBeUndefined();
        expect(layer.shouldRender()).toBe(false);

        // After adding a selection, shouldRender flips to true
        layer.addSelection(sphere);
        expect(layer.shouldRender()).toBe(true);
    });

    it("should preserve the thin effect layer assigned by the base constructor", () => {
        const layer = new GlowLayer("glow", scene);

        expect(layer.getEffectName()).toBe(GlowLayer.EffectName);
    });

    it("should bind a depth renderer for compose by default", () => {
        const layer = new SelectionOutlineLayer("outline", scene);
        const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);

        layer.addSelection(sphere);

        const bindings = bindTexturesForCompose(layer);

        expect(scene._depthRenderer).toBeDefined();
        expect(bindings.depthSampler).toBe(scene._depthRenderer![scene.activeCamera!.uniqueId].getDepthMap());
    });

    it("should not create a depth renderer when depth occlusion is disabled", () => {
        const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
        const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);

        layer.addSelection(sphere);

        const bindings = bindTexturesForCompose(layer);

        expect(scene._depthRenderer).toBeUndefined();
        expect(bindings.depthSampler).toBeUndefined();
    });

    it("should not create a depth renderer when occlusion strength is zero", () => {
        const layer = new SelectionOutlineLayer("outline", scene);
        const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);

        layer.occlusionStrength = 0;
        layer.addSelection(sphere);

        const bindings = bindTexturesForCompose(layer);

        expect(scene._depthRenderer).toBeUndefined();
        expect(bindings.depthSampler).toBeUndefined();
    });

    it("should compile depth occlusion code only when compose depth occlusion is enabled", () => {
        const defaultLayer = new SelectionOutlineLayer("defaultOutline", scene);
        const disabledLayer = new SelectionOutlineLayer("disabledOutline", scene, { useDepthOcclusion: false });
        const zeroStrengthLayer = new SelectionOutlineLayer("zeroStrengthOutline", scene);

        zeroStrengthLayer.occlusionStrength = 0;

        const defaultOptions = getMergeEffectOptions(defaultLayer);
        expect(defaultOptions.defines).toContain("#define OUTLINELAYER_DEPTH_OCCLUSION");
        expect(defaultOptions.samplers).toContain("depthSampler");
        expect(defaultOptions.uniformsNames).toContain("occlusionStrength");
        expect(defaultOptions.uniformsNames).not.toContain("useDepthOcclusion");

        for (const options of [getMergeEffectOptions(disabledLayer), getMergeEffectOptions(zeroStrengthLayer)]) {
            expect(options.defines).not.toContain("OUTLINELAYER_DEPTH_OCCLUSION");
            expect(options.samplers).not.toContain("depthSampler");
            expect(options.uniformsNames).not.toContain("occlusionStrength");
            expect(options.uniformsNames).not.toContain("occlusionThreshold");
            expect(options.uniformsNames).not.toContain("useDepthOcclusion");
        }
    });

    it("should render the selection mask without depth testing when depth occlusion is disabled", () => {
        const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
        const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);
        const subMesh = sphere.subMeshes[0];
        const thinLayer = getThinLayer(layer);
        const effect = {
            setFloat: vi.fn(),
            setFloat2: vi.fn(),
            setMatrix: vi.fn(),
            setTexture: vi.fn(),
        } as unknown as Effect;

        sphere.material = new PBRMaterial("material", scene);
        layer.addSelection(sphere);
        vi.spyOn(thinLayer as any, "_isSubMeshReady").mockReturnValue(true);
        vi.spyOn(subMesh as any, "_getDrawWrapper").mockReturnValue({ effect });
        vi.spyOn(engine, "enableEffect").mockImplementation(() => {});
        vi.spyOn(sphere as any, "_bind").mockImplementation(() => {});
        vi.spyOn(sphere as any, "_processRendering").mockImplementation(() => {});

        engine.setDepthBuffer(true);
        engine.setDepthWrite(true);
        const setDepthBuffer = vi.spyOn(engine, "setDepthBuffer");
        const setDepthWrite = vi.spyOn(engine, "setDepthWrite");

        thinLayer._renderSubMesh(subMesh);

        expect(setDepthBuffer).toHaveBeenCalledWith(false);
        expect(setDepthWrite).toHaveBeenCalledWith(false);
        expect(setDepthBuffer.mock.calls[setDepthBuffer.mock.calls.length - 1][0]).toBe(true);
        expect(setDepthWrite.mock.calls[setDepthWrite.mock.calls.length - 1][0]).toBe(true);
    });

    for (const [engineName, isWebGPU] of [
        ["WebGL2", false],
        ["WebGPU", true],
    ] as const) {
        it(`should not compile alpha-test selection sampling when no alpha-test texture exists on ${engineName}`, () => {
            Object.defineProperty(engine, "isWebGPU", { configurable: true, value: isWebGPU });

            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
            const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);
            const material = new PBRMaterial("alphaTestMaterial", scene);
            material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
            sphere.material = material;

            layer.addSelection(sphere);

            const subMesh = sphere.subMeshes[0];
            const defines = getSelectionDefines(layer, subMesh);

            expect(defines).toEqual(expect.any(String));
            expect(defines).not.toContain("#define ALPHATEST");
        });

        it(`should not compile alpha-test selection sampling when no UV set is available on ${engineName}`, () => {
            Object.defineProperty(engine, "isWebGPU", { configurable: true, value: isWebGPU });

            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
            const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);

            sphere.material = createAlphaTestMaterial();
            sphere.removeVerticesData(VertexBuffer.UVKind);
            layer.addSelection(sphere);

            const defines = getSelectionDefines(layer, sphere.subMeshes[0]);

            expect(defines).not.toContain("#define ALPHATEST");
            expect(defines).not.toContain("#define UV1");
            expect(defines).not.toContain("#define UV2");
        });

        it(`should compile alpha-test selection sampling with UV2 when UV1 is unavailable on ${engineName}`, () => {
            Object.defineProperty(engine, "isWebGPU", { configurable: true, value: isWebGPU });

            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
            const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1 }, scene);
            const uvData = sphere.getVerticesData(VertexBuffer.UVKind);

            expect(uvData).toBeDefined();
            sphere.setVerticesData(VertexBuffer.UV2Kind, uvData!);
            sphere.removeVerticesData(VertexBuffer.UVKind);
            sphere.material = createAlphaTestMaterial();
            layer.addSelection(sphere);

            const defines = getSelectionDefines(layer, sphere.subMeshes[0]);

            expect(defines).toContain("#define ALPHATEST");
            expect(defines).toContain("#define UV2");
            expect(defines).not.toContain("#define UV1");
        });
    }

    it("should serialize and parse the depth occlusion option", () => {
        const layer = new SelectionOutlineLayer("outline", scene);

        layer.useDepthOcclusion = false;

        const serialized = layer.serialize();

        expect(serialized.useDepthOcclusion).toBe(false);
        expect(serialized.options.useDepthOcclusion).toBe(false);

        const parsedLayer = SelectionOutlineLayer.Parse(serialized, scene, "");
        expect(parsedLayer.useDepthOcclusion).toBe(false);
    });

    const Antialiased = Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;

    it("should keep the tridirectional outline by default, with the merge effect, mask samples and pass area of before", () => {
        const layer = new SelectionOutlineLayer("outline", scene, { mainTextureSamples: 4 });
        const thinLayer = getThinLayer(layer) as unknown as { _tracksMergeBounds: boolean };

        expect(layer.outlineMethod).toBe(Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL);
        const options = getMergeEffectOptions(layer);
        expect(options.defines.split("\n").sort()).toEqual(["#define OUTLINELAYER_DEPTH_OCCLUSION", "#define OUTLINELAYER_SAMPLING_TRIDIRECTIONAL"]);
        expect(options.uniformsNames).toEqual(["screenSize", "outlineColor", "outlineThickness", "occlusionStrength", "occlusionThreshold"]);
        expect(layer.mainTexture.samples).toBe(4);
        expect(thinLayer._tracksMergeBounds).toBe(false);
    });

    it("should switch to and from the antialiased outline, with its own merge effect, one mask sample and bounded pass", () => {
        const layer = new SelectionOutlineLayer("outline", scene, { mainTextureSamples: 4 });
        const thinLayer = getThinLayer(layer) as unknown as { _tracksMergeBounds: boolean; _disposeMergeEffects: () => void };
        const disposeMergeEffects = vi.spyOn(thinLayer, "_disposeMergeEffects");

        layer.outlineMethod = Antialiased;
        expect(disposeMergeEffects).toHaveBeenCalledTimes(1);
        expect(getMergeEffectOptions(layer).defines).toContain("#define OUTLINELAYER_SAMPLING_ANTIALIASED");
        expect(getMergeEffectOptions(layer).uniformsNames).toContain("mergeBounds");
        // A multisample resolve would average the selection ids the antialiased outline reads. The mask changes when the
        // scene next starts rendering.
        expect(layer.mainTexture.samples).toBe(4);
        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(layer.mainTexture.samples).toBe(1);
        expect(thinLayer._tracksMergeBounds).toBe(true);

        layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_OCTADIRECTIONAL;
        expect(disposeMergeEffects).toHaveBeenCalledTimes(2);
        expect(getMergeEffectOptions(layer).defines).not.toContain("ANTIALIASED");
        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(layer.mainTexture.samples).toBe(4);
        expect(thinLayer._tracksMergeBounds).toBe(false);

        // The method is saved with the options
        layer.outlineMethod = Antialiased;
        expect(SelectionOutlineLayer.Parse(layer.serialize(), scene, "").outlineMethod).toBe(Antialiased);
    });

    it("should not create the antialiased outline's mask without a green channel, also after switching to that method", () => {
        // The antialiased outline keeps each selection's depth in the green channel, to tell which of two touching ones is in front
        const createdFormats: number[] = [];
        const createRenderTargetTexture = engine.createRenderTargetTexture.bind(engine);
        vi.spyOn(engine, "createRenderTargetTexture").mockImplementation((size, options) => {
            createdFormats.push((options as { format: number }).format);
            return createRenderTargetTexture(size, options);
        });
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        const layer = new SelectionOutlineLayer("outline", scene, { outlineMethod: Antialiased, mainTextureFormat: Constants.TEXTUREFORMAT_R });
        expect(createdFormats).toEqual([Constants.TEXTUREFORMAT_RG]);
        expect(warn).toHaveBeenCalledTimes(1);

        // The default method keeps the format asked for, and switching methods creates the mask again
        const plain = new SelectionOutlineLayer("plain", scene, { mainTextureFormat: Constants.TEXTUREFORMAT_R });
        expect(createdFormats.slice(1)).toEqual([Constants.TEXTUREFORMAT_R]);
        plain.outlineMethod = Antialiased;
        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(createdFormats.slice(2)).toEqual([Constants.TEXTUREFORMAT_RG]);
        expect(plain.mainTexture.renderList).toBe((getThinLayer(plain) as unknown as { _selection: unknown })._selection);
        expect(warn).toHaveBeenCalledTimes(2);
        plain.outlineMethod = Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL;
        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(createdFormats.slice(3)).toEqual([Constants.TEXTUREFORMAT_R]);
        layer.dispose();
    });

    it("should keep a normalized format with a green channel, and replace a normalized one without by its two-channel form", () => {
        const createdFormats: number[] = [];
        const createRenderTargetTexture = engine.createRenderTargetTexture.bind(engine);
        vi.spyOn(engine, "createRenderTargetTexture").mockImplementation((size, options) => {
            createdFormats.push((options as { format: number }).format);
            return createRenderTargetTexture(size, options);
        });
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const options = { outlineMethod: Antialiased, mainTextureType: Constants.TEXTURETYPE_UNSIGNED_SHORT };

        for (const format of [Constants.TEXTUREFORMAT_RG16_UNORM, Constants.TEXTUREFORMAT_RGBA16_UNORM, Constants.TEXTUREFORMAT_BGRA]) {
            new SelectionOutlineLayer("outline", scene, { ...options, mainTextureFormat: format });
        }
        expect(createdFormats).toEqual([Constants.TEXTUREFORMAT_RG16_UNORM, Constants.TEXTUREFORMAT_RGBA16_UNORM, Constants.TEXTUREFORMAT_BGRA]);
        expect(warn).not.toHaveBeenCalled();

        // A 16-bit normalized single channel becomes 16-bit normalized RG, which suits the same unsigned short type
        new SelectionOutlineLayer("outline", scene, { ...options, mainTextureFormat: Constants.TEXTUREFORMAT_R16_UNORM });
        expect(createdFormats.slice(3)).toEqual([Constants.TEXTUREFORMAT_RG16_UNORM]);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("should change the mask for a new outline method before the next render, also when switched while the mask renders", async () => {
        const camera = new FreeCamera("maskCamera", new Vector3(0, 0, -10), scene);
        camera.setTarget(Vector3.Zero());
        scene.activeCamera = camera;
        const createdFormats: number[] = [];
        const createRenderTargetTexture = engine.createRenderTargetTexture.bind(engine);
        vi.spyOn(engine, "createRenderTargetTexture").mockImplementation((size, options) => {
            createdFormats.push((options as { format: number }).format);
            return createRenderTargetTexture(size, options);
        });
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false, mainTextureFormat: Constants.TEXTUREFORMAT_R });
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.material = new StandardMaterial("boxMaterial", scene);
        layer.addSelection(box);
        for (let i = 0; i < 3; ++i) {
            scene.render();
            await vi.dynamicImportSettled();
        }

        // Switch from a callback of the mask render: the mask being rendered is the one compose samples
        let renderedMask: unknown = null;
        let composedMask: unknown = null;
        const switchObserver = layer.onBeforeRenderMeshToEffect.addOnce(() => {
            layer.outlineMethod = Antialiased;
            renderedMask = layer.mainTexture;
        });
        const composeObserver = layer.onBeforeComposeObservable.add(() => (composedMask = layer.mainTexture));
        const dispose = vi.spyOn(layer.mainTexture, "dispose");
        scene.render();
        expect(renderedMask).not.toBeNull();
        expect(composedMask).toBe(renderedMask);
        expect(dispose).not.toHaveBeenCalled();
        expect(layer.mainTexture).toBe(renderedMask);

        // Before the next mask render, the mask is created again for the antialiased outline, which needs the green channel
        scene.render();
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(layer.mainTexture).not.toBe(renderedMask);
        expect(createdFormats.at(-1)).toBe(Constants.TEXTUREFORMAT_RG);
        expect(composedMask).toBe(layer.mainTexture);
        layer.onBeforeRenderMeshToEffect.remove(switchObserver);
        layer.onBeforeComposeObservable.remove(composeObserver);
    });

    it("should compare camera space depths by sign, in the scene's handedness, also when it changes, for the antialiased outline", () => {
        const layer = new SelectionOutlineLayer("outline", scene, { outlineMethod: Antialiased, storeCameraSpaceZ: true, useDepthOcclusion: true });
        layer.occlusionStrength = 0;
        expect(getMergeEffectOptions(layer).uniformsNames).toContain("outlineDepthSign");
        const thinLayer = getThinLayer(layer) as unknown as { _internalCompose: (effect: Effect, renderIndex: number) => void; _disposeMergeEffects: () => void };
        const disposeMergeEffects = vi.spyOn(thinLayer, "_disposeMergeEffects");
        vi.spyOn(engine, "drawElementsType").mockImplementation(() => {});
        const composeDepthSign = () => {
            const floats: Record<string, number> = {};
            const effect = {
                setTexture: vi.fn(),
                setFloat: (name: string, value: number) => (floats[name] = value),
                setFloat2: vi.fn(),
                setFloat4: vi.fn(),
                setColor3: vi.fn(),
            } as unknown as Effect;
            thinLayer._internalCompose(effect, 0);
            return floats["outlineDepthSign"];
        };

        expect(composeDepthSign()).toBe(1);
        // Camera space Z decreases away from a right-handed camera; the sign follows the scene without rebuilding the effect
        scene.useRightHandedSystem = true;
        expect(composeDepthSign()).toBe(-1);
        scene.useRightHandedSystem = false;
        expect(composeDepthSign()).toBe(1);
        expect(disposeMergeEffects).not.toHaveBeenCalled();

        // A normalized depth grows away from the camera in either handedness
        const normalized = new SelectionOutlineLayer("outline", scene, { outlineMethod: Antialiased });
        scene.useRightHandedSystem = true;
        const normalizedThin = getThinLayer(normalized) as unknown as { _internalCompose: (effect: Effect, renderIndex: number) => void };
        const floats: Record<string, number> = {};
        normalizedThin._internalCompose(
            {
                setTexture: vi.fn(),
                setFloat: (name: string, value: number) => (floats[name] = value),
                setFloat2: vi.fn(),
                setFloat4: vi.fn(),
                setColor3: vi.fn(),
            } as unknown as Effect,
            0
        );
        expect(floats["outlineDepthSign"]).toBe(1);
    });

    it("should rebuild the merge effect when depth occlusion changes, which decides who owns shared boundaries", () => {
        const layer = new SelectionOutlineLayer("outline", scene, { outlineMethod: Antialiased });
        layer.occlusionStrength = 0;

        expect(getMergeEffectOptions(layer).defines).toContain("#define OUTLINELAYER_DEPTH_ORDER");
        const disposeMergeEffects = vi.spyOn(getThinLayer(layer) as unknown as { _disposeMergeEffects: () => void }, "_disposeMergeEffects");
        layer.useDepthOcclusion = false;
        expect(disposeMergeEffects).toHaveBeenCalledTimes(1);
        expect(getMergeEffectOptions(layer).defines).not.toContain("OUTLINELAYER_DEPTH_ORDER");
        layer.useDepthOcclusion = false;
        expect(disposeMergeEffects).toHaveBeenCalledTimes(1);
        layer.useDepthOcclusion = true;
        expect(disposeMergeEffects).toHaveBeenCalledTimes(2);
    });

    describe("merge bounds", () => {
        const renderAndCaptureCompose = (layer: SelectionOutlineLayer) => {
            const mergeBounds: Array<[number, number, number, number]> = [];
            let inCompose = false;
            let composeDraws = 0;
            const before = layer.onBeforeComposeObservable.add(() => (inCompose = true));
            const after = layer.onAfterComposeObservable.add(() => (inCompose = false));
            const setFloat4 = vi.spyOn(EffectClass.prototype, "setFloat4").mockImplementation(function (this: Effect, name: string, x: number, y: number, z: number, w: number) {
                if (inCompose && name === "mergeBounds") {
                    mergeBounds.push([x, y, z, w]);
                }
                return this;
            });
            const drawElementsType = engine.drawElementsType.bind(engine);
            const draw = vi.spyOn(engine, "drawElementsType").mockImplementation((fillMode, indexStart, indexCount, instancesCount) => {
                if (inCompose) {
                    composeDraws++;
                }
                return drawElementsType(fillMode, indexStart, indexCount, instancesCount);
            });
            try {
                scene.render();
            } finally {
                layer.onBeforeComposeObservable.remove(before);
                layer.onAfterComposeObservable.remove(after);
                setFloat4.mockRestore();
                draw.mockRestore();
            }
            return { mergeBounds, composeDraws };
        };

        const createSelectedBox = async (thickness: number, alphaBlendingMode = Constants.ALPHA_COMBINE) => {
            const camera = new FreeCamera("boundsCamera", new Vector3(0, 0, -10), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;
            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false, outlineMethod: Antialiased, alphaBlendingMode });
            layer.outlineThickness = thickness;
            const box = MeshBuilder.CreateBox("box", { size: 0.5 }, scene);
            box.position.set(2, 1.5, 0);
            box.material = new StandardMaterial("boxMaterial", scene);
            layer.addSelection(box);
            for (let i = 0; i < 3; ++i) {
                scene.render();
                await vi.dynamicImportSettled();
            }
            return { layer, box };
        };

        // The rectangle drawn, in NDC, from the mergeBounds uniform
        const toRectangle = ([halfWMinus1, halfHMinus1, centerX, centerY]: [number, number, number, number]) => ({
            minX: centerX - halfWMinus1 - 1,
            maxX: centerX + halfWMinus1 + 1,
            minY: centerY - halfHMinus1 - 1,
            maxY: centerY + halfHMinus1 + 1,
        });

        it("should draw the outline only around the selection, widened by the thickness", async () => {
            const { layer, box } = await createSelectedBox(8);

            const tight = renderAndCaptureCompose(layer);
            expect(tight.composeDraws).toBe(1);
            expect(tight.mergeBounds).toHaveLength(1);
            const rectangle = toRectangle(tight.mergeBounds[0]);
            expect(rectangle.maxX - rectangle.minX).toBeLessThan(1);

            // The rectangle holds the projected box and the thickness + 1 texels the outline reaches beyond it
            const pad = (2 * 9) / layer.mainTexture.getSize().width;
            for (const corner of box.getBoundingInfo().boundingBox.vectorsWorld) {
                const ndc = Vector3.TransformCoordinates(corner, scene.getTransformMatrix());
                expect(ndc.x - pad).toBeGreaterThan(rectangle.minX);
                expect(ndc.x + pad).toBeLessThan(rectangle.maxX);
                expect(ndc.y - pad).toBeGreaterThan(rectangle.minY);
                expect(ndc.y + pad).toBeLessThan(rectangle.maxY);
            }

            // A thicker outline widens it
            layer.outlineThickness = 20;
            const wider = toRectangle(renderAndCaptureCompose(layer).mergeBounds[0]);
            expect(wider.maxX - wider.minX).toBeCloseTo(rectangle.maxX - rectangle.minX + (4 * 12) / layer.mainTexture.getSize().width, 5);
        });

        it("should skip the outline pass when no selected mesh is on screen, and draw it again when one is", async () => {
            const { layer, box } = await createSelectedBox(2);

            box.position.set(100, 0, 0);
            expect(renderAndCaptureCompose(layer).composeDraws).toBe(0);

            box.position.set(0, 0, 0);
            const back = renderAndCaptureCompose(layer);
            expect(back.composeDraws).toBe(1);
            expect(back.mergeBounds[0][0]).toBeLessThan(0);
        });

        it("should draw the outline over the whole screen when it cannot bound the selection", async () => {
            const { layer, box } = await createSelectedBox(2);

            // A mesh always selected as active may have bounds that do not hold its geometry
            box.alwaysSelectAsActiveMesh = true;
            const fullScreen = renderAndCaptureCompose(layer);
            expect(fullScreen.composeDraws).toBe(1);
            expect(fullScreen.mergeBounds).toEqual([[0, 0, 0, 0]]);

            box.alwaysSelectAsActiveMesh = false;
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);
        });

        it("should draw the outline over the whole screen with a blend mode that changes pixels without outline", async () => {
            // The outline color is drawn with zero alpha away from the outline, which only leaves the pixel unchanged when
            // blended by its alpha
            for (const alphaBlendingMode of [Constants.ALPHA_ONEONE, Constants.ALPHA_PREMULTIPLIED, Constants.ALPHA_DISABLE]) {
                const { layer, box } = await createSelectedBox(2, alphaBlendingMode);
                expect(renderAndCaptureCompose(layer).mergeBounds).toEqual([[0, 0, 0, 0]]);

                box.position.set(100, 0, 0);
                expect(renderAndCaptureCompose(layer).composeDraws).toBe(1);
                layer.dispose();
            }
            const { layer } = await createSelectedBox(2, Constants.ALPHA_ADD);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);
        });

        it("should bound the pass on Babylon Native, which tracks the alpha mode and equation but not the blend state", async () => {
            const { layer } = await createSelectedBox(2);
            // The native engine's own setAlphaMode and setAlphaEquation, which encode commands and keep _alphaMode and
            // _alphaEquation, but leave alphaState as it was: blending off, with no factors
            vi.stubGlobal("_native", { Engine: new Proxy({}, { get: (_target, name) => String(name) }) });
            onTestFinished(() => {
                vi.unstubAllGlobals();
            });
            const native = engine as unknown as { _commandBufferEncoder: object };
            native._commandBufferEncoder = { startEncodingCommand: () => {}, encodeCommandArgAsUInt32: () => {}, finishEncodingCommand: () => {} };
            vi.spyOn(engine, "setAlphaMode").mockImplementation(function (this: Engine, mode: number, noDepthWriteChange?: boolean, targetIndex?: number) {
                ThinNativeEngine.prototype.setAlphaMode.call(this, mode, noDepthWriteChange, targetIndex);
            });
            vi.spyOn(engine, "setAlphaEquation").mockImplementation(function (this: Engine, equation: number, targetIndex?: number) {
                ThinNativeEngine.prototype.setAlphaEquation.call(this, equation, targetIndex);
            });
            expect(engine._isNativeEngine()).toBe(false);
            expect(ThinNativeEngine.prototype._isNativeEngine()).toBe(true);
            vi.spyOn(engine, "_isNativeEngine").mockReturnValue(true);
            vi.spyOn(engine.alphaState, "alphaBlend", "get").mockReturnValue(false);
            engine.alphaState._blendFunctionParameters.fill(null);
            engine.alphaState._blendEquationParameters.fill(null);

            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);

            // A MIN equation set from a callback is tracked there too, and gets the whole screen
            const observer = layer.onBeforeComposeObservable.add(() => engine.setAlphaEquation(Constants.ALPHA_EQUATION_MIN));
            expect(renderAndCaptureCompose(layer).mergeBounds).toEqual([[0, 0, 0, 0]]);
            layer.onBeforeComposeObservable.remove(observer);
            engine.setAlphaEquation(Constants.ALPHA_EQUATION_ADD);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);

            // Native applies an equation to every target but caches it for the one given: any cached MIN gets the whole screen
            engine.setAlphaEquation(Constants.ALPHA_EQUATION_MIN, 1);
            expect(renderAndCaptureCompose(layer).mergeBounds).toEqual([[0, 0, 0, 0]]);
            engine.setAlphaEquation(Constants.ALPHA_EQUATION_ADD, 1);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);
        });

        it("should draw the outline over the whole screen when a callback turns blending off on an engine that tracks it", async () => {
            const { layer, box } = await createSelectedBox(2);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);

            // With ALPHA_COMBINE already the engine's cached alpha mode, compose's setAlphaMode returns early and does not turn
            // blending back on: unblended, pixels without outline would be overwritten
            const observer = layer.onBeforeComposeObservable.add(() => {
                engine.setAlphaMode(Constants.ALPHA_COMBINE);
                engine.alphaState.setAlphaBlend(false, 0);
                // An earlier multiple render target pass left target 1 blending, which compose does not draw to
                engine.alphaState.setAlphaBlend(true, 1);
            });
            expect(renderAndCaptureCompose(layer).mergeBounds).toEqual([[0, 0, 0, 0]]);
            box.position.set(100, 0, 0);
            expect(renderAndCaptureCompose(layer).composeDraws).toBe(1);
            layer.onBeforeComposeObservable.remove(observer);
        });

        it("should draw the outline over the whole screen when a callback sets a MIN blend equation in the engine's blend state", async () => {
            const { layer } = await createSelectedBox(2);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);

            // Set on the blend state directly, so the engine's cached equation stays ADD
            const observer = layer.onBeforeComposeObservable.add(() =>
                engine.alphaState.setAlphaEquationParameters(Constants.GL_ALPHA_EQUATION_MIN, Constants.GL_ALPHA_EQUATION_MIN)
            );
            expect(renderAndCaptureCompose(layer).mergeBounds).toEqual([[0, 0, 0, 0]]);
            layer.onBeforeComposeObservable.remove(observer);
            engine.alphaState.setAlphaEquationParameters(Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);
        });

        it("should draw the outline over the whole screen when the blend equation set for compose is not additive", async () => {
            const { layer } = await createSelectedBox(2);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);

            // MIN ignores the blend factors, so the zero alpha of pixels without outline no longer leaves them unchanged
            const observer = layer.onBeforeComposeObservable.add(() => engine.setAlphaEquation(Constants.ALPHA_EQUATION_MIN));
            expect(renderAndCaptureCompose(layer).mergeBounds).toEqual([[0, 0, 0, 0]]);
            layer.onBeforeComposeObservable.remove(observer);
            engine.setAlphaEquation(Constants.ALPHA_EQUATION_ADD);
            expect(renderAndCaptureCompose(layer).mergeBounds[0][0]).toBeLessThan(0);
        });

        it("should not bound the pass of the default outline", async () => {
            const { layer } = await createSelectedBox(2);
            layer.outlineMethod = Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL;
            const captured = renderAndCaptureCompose(layer);
            expect(captured.composeDraws).toBe(1);
            expect(captured.mergeBounds).toEqual([]);
        });
    });

    describe("outline colors", () => {
        type ThinLayer = ThinSelectionOutlineLayer & { _internalCompose: (effect: Effect, renderIndex: number) => void };
        const getThin = (layer: SelectionOutlineLayer) => getThinLayer(layer) as unknown as ThinLayer;
        // The format the mask texture is created with
        const getMaskFormat = (layer: SelectionOutlineLayer) => (layer as unknown as { _getMainTextureFormat: () => number })._getMainTextureFormat();
        const colorIndexOf = (layer: SelectionOutlineLayer, mesh: AbstractMesh) => {
            const thin = getThin(layer);
            return thin._selectionColorIndices[thin._selection!.indexOf(mesh)];
        };
        const selectionIdOf = (layer: SelectionOutlineLayer, mesh: AbstractMesh) => {
            const thin = getThin(layer);
            return thin._selectionIds[thin._selection!.indexOf(mesh)];
        };
        const composeColors = (layer: SelectionOutlineLayer) => {
            let uploaded: number[] = [];
            const effect = {
                setTexture: vi.fn(),
                setFloat: vi.fn(),
                setFloat2: vi.fn(),
                setFloat4: vi.fn(),
                setColor3: vi.fn(),
                setFloatArray4: (_name: string, values: Float32Array) => {
                    uploaded = Array.from(values);
                },
            } as unknown as Effect;
            vi.spyOn(engine, "drawElementsType").mockImplementation(() => {});
            getThin(layer)._internalCompose(effect, 0);
            return uploaded;
        };

        it("should keep the mask, shaders and samples of a layer without colors, and switch them on with the first color", () => {
            const layer = new SelectionOutlineLayer("outline", scene, { mainTextureSamples: 4 });
            const boxes = [0, 1].map((i) => MeshBuilder.CreateBox(`box${i}`, {}, scene));

            layer.addSelection(boxes[0]);
            layer.addSelection(boxes[0 + 1], 0);
            // Without colors: the two-channel mask, its samples, and the single outline color
            expect(getMaskFormat(layer)).toBe(Constants.TEXTUREFORMAT_RG);
            expect(layer.mainTexture.samples).toBe(4);
            expect(getMergeEffectOptions(layer).uniformsNames).toContain("outlineColor");
            expect(getMergeEffectOptions(layer).defines).not.toContain("OUTLINELAYER_COLORS");
            expect(getSelectionDefines(layer, boxes[0].subMeshes[0])).not.toContain("OUTLINELAYER_COLORS");

            const mask = layer.mainTexture;
            const colored = MeshBuilder.CreateBox("colored", {}, scene);
            layer.addSelection(colored, 1);
            // The mask is created again before the scene next renders, so a selection added while it renders is safe
            expect(layer.mainTexture).toBe(mask);
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect(layer.mainTexture).not.toBe(mask);
            // The mask gets a channel for the color index and one sample, which a resolve cannot average
            expect(getMaskFormat(layer)).toBe(Constants.TEXTUREFORMAT_RGBA);
            expect(layer.mainTexture.samples).toBe(1);
            expect(layer.mainTexture.renderList).toBe(getThin(layer)._selection);
            expect(getMergeEffectOptions(layer).uniformsNames).toContain("outlineColors");
            expect(getMergeEffectOptions(layer).defines).toContain("#define OUTLINELAYER_COLORS");
            expect(getSelectionDefines(layer, colored.subMeshes[0])).toContain("#define OUTLINELAYER_COLORS");
            // The frame graph task creates its mask from the thin layer's options
            expect(getThin(layer)._options.mainTextureFormat).toBe(Constants.TEXTUREFORMAT_RGBA);
        });

        it("should give a normalized mask the four-channel normalized format once colors are used", () => {
            const layer = new SelectionOutlineLayer("outline", scene, {
                mainTextureType: Constants.TEXTURETYPE_UNSIGNED_SHORT,
                mainTextureFormat: Constants.TEXTUREFORMAT_RG16_UNORM,
            });
            layer.addSelection(MeshBuilder.CreateBox("box", {}, scene));
            expect(getMaskFormat(layer)).toBe(Constants.TEXTUREFORMAT_RG16_UNORM);
            // The blue channel for the color index, with a format that still suits the unsigned short type
            layer.addSelection(MeshBuilder.CreateBox("colored", {}, scene), 1);
            expect(getMaskFormat(layer)).toBe(Constants.TEXTUREFORMAT_RGBA16_UNORM);
        });

        it("should give the mask pass ids that carry the color index only once colors are used", () => {
            const layer = new SelectionOutlineLayer("outline", scene);
            const thin = getThin(layer) as unknown as { _getMaskSelectionId: (ids: number[], uniqueId: number) => number | undefined };
            const plainIds = getThin(layer)._meshUniqueIdToSelectionId;
            const boxes = [0, 1, 2].map((i) => MeshBuilder.CreateBox(`box${i}`, {}, scene));

            layer.addSelection(boxes[0]);
            layer.addSelection(boxes[1]);
            expect(boxes.slice(0, 2).map((box) => thin._getMaskSelectionId(plainIds, box.uniqueId))).toEqual([1, 2]);

            layer.addSelection(boxes[2], ThinSelectionOutlineLayer.MaxOutlineColors - 1);
            const max = ThinSelectionOutlineLayer.MaxOutlineColors;
            expect(boxes.map((box) => thin._getMaskSelectionId(plainIds, box.uniqueId))).toEqual([1, max + 1, 2 * max + max - 1 + 1]);
            expect(boxes.map((box) => selectionIdOf(layer, box))).toEqual([1, 2, 3]);
        });

        it("should warn and use color 0 for a color index out of range", () => {
            const layer = new SelectionOutlineLayer("outline", scene);
            const box = MeshBuilder.CreateBox("box", {}, scene);
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            for (const colorIndex of [-1, 0.5, ThinSelectionOutlineLayer.MaxOutlineColors]) {
                layer.clearSelection();
                layer.addSelection(box, colorIndex);
                expect(colorIndexOf(layer, box)).toBe(0);
            }
            expect(warn).toHaveBeenCalledTimes(3);
            expect(getMaskFormat(layer)).toBe(Constants.TEXTUREFORMAT_RG);
        });

        it("should upload every outline color, with outlineColor standing in for missing ones", () => {
            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
            layer.addSelection(MeshBuilder.CreateBox("box", {}, scene), 2);
            layer.outlineColor = new Color3(1, 0, 0);
            layer.outlineColors[2] = new Color3(0, 0, 1);

            const uploaded = composeColors(layer);
            expect(uploaded.length).toBe(ThinSelectionOutlineLayer.MaxOutlineColors * 4);
            expect(uploaded.slice(0, 4)).toEqual([1, 0, 0, 1]);
            expect(uploaded.slice(4, 8)).toEqual([1, 0, 0, 1]);
            expect(uploaded.slice(8, 12)).toEqual([0, 0, 1, 1]);
            expect(uploaded.slice(-4)).toEqual([1, 0, 0, 1]);
        });

        it("should keep composing when the palette is emptied", () => {
            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
            layer.addSelection(MeshBuilder.CreateBox("box", {}, scene), 1);

            layer.outlineColors.length = 0;
            const uploaded = composeColors(layer);
            // outlineColor comes back as the default color, and stands in for every index
            expect(uploaded.slice(0, 4)).toEqual([1, 0.5, 0, 1]);
            expect(uploaded.slice(-4)).toEqual([1, 0.5, 0, 1]);
            expect(layer.outlineColor.asArray()).toEqual([1, 0.5, 0]);
        });

        it("should serialize and parse the outline colors and the color index of each selection", () => {
            const layer = new SelectionOutlineLayer("outline", scene);
            const first = MeshBuilder.CreateBox("first", {}, scene);
            const second = MeshBuilder.CreateBox("second", {}, scene);

            layer.outlineColors[1] = new Color3(0, 1, 0);
            layer.addSelection(first);
            layer.addSelection(second, 1);

            const parsedLayer = SelectionOutlineLayer.Parse(layer.serialize(), scene, "");

            expect(parsedLayer.outlineColors.map((color) => color.asArray())).toEqual([
                [1, 0.5, 0],
                [0, 1, 0],
            ]);
            expect(colorIndexOf(parsedLayer, first)).toBe(0);
            expect(colorIndexOf(parsedLayer, second)).toBe(1);
        });

        it("should parse a palette with indices that have no color", () => {
            const layer = new SelectionOutlineLayer("outline", scene);
            const box = MeshBuilder.CreateBox("box", {}, scene);
            layer.outlineColors[2] = new Color3(0, 0, 1);
            layer.addSelection(box, 1);

            // Through JSON, as a saved scene would be: the index without a color becomes null
            const serialized = JSON.parse(JSON.stringify(layer.serialize()));
            expect(serialized.outlineColors).toEqual([[1, 0.5, 0], null, [0, 0, 1]]);

            const parsedLayer = SelectionOutlineLayer.Parse(serialized, scene, "");
            expect(parsedLayer.outlineColors[0].asArray()).toEqual([1, 0.5, 0]);
            expect(parsedLayer.outlineColors[1]).toBeUndefined();
            expect(parsedLayer.outlineColors[2].asArray()).toEqual([0, 0, 1]);
            expect(colorIndexOf(parsedLayer, box)).toBe(1);
        });

        it("should give a layer saved before outline colors a mask with a color channel once a color is used", () => {
            // Saved layers store their options, including the two-channel mask format that is the default without colors
            const saved = JSON.parse(JSON.stringify(new SelectionOutlineLayer("outline", scene).serialize()));
            delete saved.outlineColors;
            saved.options.mainTextureFormat = Constants.TEXTUREFORMAT_RG;

            const parsedLayer = SelectionOutlineLayer.Parse(saved, scene, "");
            parsedLayer.addSelection(MeshBuilder.CreateBox("box", {}, scene), 1);
            expect(getMaskFormat(parsedLayer)).toBe(Constants.TEXTUREFORMAT_RGBA);
        });

        it("should serialize the selection and color index of instances and thin instances", () => {
            const layer = new SelectionOutlineLayer("outline", scene);
            const source = MeshBuilder.CreateBox("source", {}, scene);
            const firstInstance = source.createInstance("firstInstance");
            const secondInstance = source.createInstance("secondInstance");
            // Thin instances need instanced arrays, which the null engine does not report
            (engine.getCaps() as { instancedArrays: boolean }).instancedArrays = true;
            const thinInstanced = MeshBuilder.CreateBox("thin", {}, scene);
            thinInstanced.thinInstanceAddSelf();
            thinInstanced.thinInstanceAdd(thinInstanced.getWorldMatrix().clone());
            const plain = MeshBuilder.CreateBox("plain", {}, scene);

            layer.addSelection(firstInstance, 1);
            layer.addSelection([secondInstance, thinInstanced], 2);
            layer.addSelection(plain, 3);

            const serialized = JSON.parse(JSON.stringify(layer.serialize()));
            const selections = Object.values(serialized.selection) as { meshIds: string[]; colorIndex: number }[];
            expect(selections).toEqual([
                { meshIds: ["firstInstance"], colorIndex: 1 },
                { meshIds: ["secondInstance", "thin"], colorIndex: 2 },
                { meshIds: ["plain"], colorIndex: 3 },
            ]);

            // Parsing selects them again with the same colors, in the same groups
            layer.dispose();
            const parsedLayer = SelectionOutlineLayer.Parse(serialized, scene, "");
            expect([firstInstance, secondInstance, thinInstanced, plain].map((mesh) => colorIndexOf(parsedLayer, mesh))).toEqual([1, 2, 2, 3]);
            expect(selectionIdOf(parsedLayer, secondInstance)).toBe(selectionIdOf(parsedLayer, thinInstanced));
            expect(new Set([firstInstance, secondInstance, plain].map((mesh) => selectionIdOf(parsedLayer, mesh))).size).toBe(3);
        });

        it("should keep the selection ids in step with the selection when meshes are removed", () => {
            const layer = new SelectionOutlineLayer("outline", scene);
            const thin = getThin(layer);
            const meshes = [0, 1, 2].map((i) => MeshBuilder.CreateBox(`box${i}`, {}, scene));
            meshes.forEach((mesh, i) => layer.addSelection(mesh, i + 1));

            layer._disposeMesh(meshes[1]);
            expect(thin._selection!.map((mesh) => mesh.name)).toEqual(["box0", "box2"]);
            expect(thin._selectionIds).toEqual([1, 3]);
            expect(thin._selectionColorIndices).toEqual([1, 3]);

            layer.clearSelection();
            expect(thin._selectionIds).toEqual([]);
            expect(thin._selectionColorIndices).toEqual([]);
        });

        it("should look the outline color up only for pixels that show it", async () => {
            await import("core/Shaders/selectionOutline.fragment");
            await import("core/ShadersWGSL/selectionOutline.fragment");
            // The lookup reads four more mask texels; most pixels of the pass have no outline, and keep the default color
            // unless the blend state of compose lets them change the destination
            for (const fragment of [ShaderStore.ShadersStore["selectionOutlinePixelShader"], ShaderStore.ShadersStoreWGSL["selectionOutlinePixelShader"]]) {
                expect(fragment.split("outlineColorChannel(colorUV)")).toHaveLength(2);
                expect(fragment).toMatch(/if\s*\(finalOutlineMask\s*>\s*0\.0\s*\|\|\s*(uniforms\.)?outlineColorEveryPixel\s*>\s*0\.0\)\s*\{[^}]*outlineColorChannel\(colorUV\)/);
            }
        });

        it("should look the outline color up for every pixel when pixels without outline change the destination", () => {
            const box = MeshBuilder.CreateBox("box", {}, scene);
            for (const [alphaBlendingMode, everyPixel] of [
                [Constants.ALPHA_COMBINE, 0],
                [Constants.ALPHA_ADD, 0],
                [Constants.ALPHA_ONEONE, 1],
                [Constants.ALPHA_PREMULTIPLIED, 1],
                [Constants.ALPHA_DISABLE, 1],
            ]) {
                const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false, alphaBlendingMode });
                layer.addSelection(box, 1);
                expect(getMergeEffectOptions(layer).uniformsNames).toContain("outlineColorEveryPixel");
                // Compose sets the layer's alpha mode before drawing
                engine.setAlphaMode(alphaBlendingMode);
                const floats: Record<string, number> = {};
                const effect = {
                    setTexture: vi.fn(),
                    setFloat: (name: string, value: number) => (floats[name] = value),
                    setFloat2: vi.fn(),
                    setFloat4: vi.fn(),
                    setColor3: vi.fn(),
                    setFloatArray4: vi.fn(),
                } as unknown as Effect;
                vi.spyOn(engine, "drawElementsType").mockImplementation(() => {});
                getThin(layer)._internalCompose(effect, 0);
                expect(floats["outlineColorEveryPixel"], `alpha mode ${alphaBlendingMode}`).toBe(everyPixel);
                layer.dispose();
            }
        });

        it("should split the selection id that carries a color at high precision, before the fragment shader", async () => {
            await import("core/Shaders/selection.vertex");
            await import("core/Shaders/selection.fragment");
            const vertex = ShaderStore.ShadersStore["selectionVertexShader"];
            const fragment = ShaderStore.ShadersStore["selectionPixelShader"];
            // A mediump float (16 bits on some mobile GPUs) cannot hold every id above 2048, which 256 selections with
            // colors reach: the id is declared highp where it arrives, in the vertex shader, and split there
            expect(vertex).toContain("attribute highp float instanceSelectionId;");
            expect(vertex).toContain("uniform highp float selectionId;");
            expect(vertex).toMatch(/highp float selectionNumber\s*=\s*floor\(/);
            // The fragment shader gets the selection number and the color index, which mediump holds exactly
            const colorsBlock = fragment.slice(fragment.indexOf("#ifdef OUTLINELAYER_COLORS"), fragment.indexOf("#elif defined(INSTANCES)"));
            expect(colorsBlock).toContain("vSelectionNumber");
            expect(colorsBlock).not.toContain("selectionId");
        });

        it("should give a thin-instanced mesh its selection id as a uniform, which follows when colors are switched on", async () => {
            const camera = new FreeCamera("idsCamera", new Vector3(0, 0, -10), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;
            const material = new StandardMaterial("material", scene);
            const box = MeshBuilder.CreateBox("box", {}, scene);
            box.material = material;
            // Thin instances need instanced arrays, which the null engine does not report
            (engine.getCaps() as { instancedArrays: boolean }).instancedArrays = true;
            const thinInstanced = MeshBuilder.CreateBox("thin", {}, scene);
            thinInstanced.material = material;
            thinInstanced.thinInstanceAddSelf();
            thinInstanced.thinInstanceAdd(Matrix.Translation(2, 0, 0));
            expect(thinInstanced.thinInstanceCount).toBe(2);

            const layer = new SelectionOutlineLayer("outline", scene, { useDepthOcclusion: false });
            layer.addSelection(box);
            layer.addSelection(thinInstanced);
            // The thin instances share the mesh's selection id: no per-instance buffer, which every layer would share
            expect(thinInstanced._userThinInstanceBuffersStorage?.data[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName]).toBeUndefined();

            const renderSelectionIds = async () => {
                const ids: Record<string, number[]> = {};
                let drawn = "";
                const observer = layer.onBeforeRenderMeshToEffect.add((mesh) => (drawn = mesh.name));
                const setFloat = vi.spyOn(EffectClass.prototype, "setFloat").mockImplementation(function (this: Effect, name: string, value: number) {
                    if (name === "selectionId") {
                        (ids[drawn] ??= []).push(value);
                    }
                    return this;
                });
                try {
                    for (let i = 0; i < 3; ++i) {
                        scene.render();
                        await vi.dynamicImportSettled();
                    }
                } finally {
                    setFloat.mockRestore();
                    layer.onBeforeRenderMeshToEffect.remove(observer);
                }
                return ids;
            };

            expect(new Set((await renderSelectionIds())["thin"])).toEqual(new Set([2]));
            // With colors, the id carries the color index: selection 2 with color 0 becomes (2 - 1) * 8 + 0 + 1
            layer.addSelection(MeshBuilder.CreateBox("colored", {}, scene), 1);
            expect(new Set((await renderSelectionIds())["thin"])).toEqual(new Set([ThinSelectionOutlineLayer.MaxOutlineColors + 1]));
        });

        it("should draw an instance selected in two layers with each layer's own selection id", async () => {
            const camera = new FreeCamera("idsCamera", new Vector3(0, 0, -10), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;
            const source = MeshBuilder.CreateBox("source", {}, scene);
            source.material = new StandardMaterial("sourceMaterial", scene);
            const instance = source.createInstance("instance");
            instance.position.x = 2;
            const kind = ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName;

            const first = new SelectionOutlineLayer("first", scene, { useDepthOcclusion: false });
            const second = new SelectionOutlineLayer("second", scene, { useDepthOcclusion: false });
            first.addSelection(MeshBuilder.CreateBox("other", {}, scene));
            first.addSelection(instance, 1);
            second.addSelection(instance, 2);

            const drawnIds: Record<string, number[]> = { first: [], second: [] };
            for (const layer of [first, second]) {
                layer.onBeforeRenderMeshToEffect.add((mesh) => {
                    if (mesh === source) {
                        drawnIds[layer.name].push(instance.instancedBuffers[kind]);
                    }
                });
            }
            for (let i = 0; i < 3; ++i) {
                scene.render();
                await vi.dynamicImportSettled();
            }

            // Selection 2 with color 1 in the first layer, selection 1 with color 2 in the second
            const max = ThinSelectionOutlineLayer.MaxOutlineColors;
            expect(drawnIds.first.length).toBeGreaterThan(0);
            expect(drawnIds.second.length).toBeGreaterThan(0);
            expect(new Set(drawnIds.first)).toEqual(new Set([max + 1 + 1]));
            expect(new Set(drawnIds.second)).toEqual(new Set([2 + 1]));
        });
    });
});
