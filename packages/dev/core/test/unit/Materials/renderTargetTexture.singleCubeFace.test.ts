import { describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinWebGPUEngine } from "core/Engines/thinWebGPUEngine";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUSnapshotRendering } from "core/Engines/WebGPU/webgpuSnapshotRendering";
import { Constants } from "core/Engines/constants";
import { Scene } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Vector3 } from "core/Maths/math.vector";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture.pure";
import { ReflectionProbe } from "core/Probes/reflectionProbe.pure";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";

function createWebGPUCubeMipEngine() {
    const generateMipmaps = vi.fn();
    const generateCubeMipmaps = vi.fn();
    const engine = Object.create(WebGPUEngine.prototype) as any;
    engine._renderEncoder = {};
    engine._lazyClearTarget = null;
    engine._endCurrentRenderPass = vi.fn();
    engine._textureHelper = { generateMipmaps, generateCubeMipmaps };
    return { engine: engine as WebGPUEngine, generateMipmaps, generateCubeMipmaps };
}

function createCubeRttHarness(options?: { perFaceMipGen?: boolean; generateMipMaps?: boolean; withSnapshotRendering?: boolean }) {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera("cam", Vector3.Zero(), scene);
    scene.activeCamera = camera;

    const perFaceMipGen = options?.perFaceMipGen ?? false;
    const helperGenerateMipmaps = vi.fn();
    const helperGenerateCubeMipmaps = vi.fn();
    const generateMipMapsForCubemapSpy = vi.spyOn(engine, "generateMipMapsForCubemap").mockImplementation((texture: InternalTexture) => {
        if (perFaceMipGen && texture.generateMipMaps) {
            const fakeWebGPU = {
                _renderEncoder: {},
                _lazyClearTarget: null,
                _endCurrentRenderPass: () => {},
                _textureHelper: { generateMipmaps: helperGenerateMipmaps, generateCubeMipmaps: helperGenerateCubeMipmaps },
            };
            ThinWebGPUEngine.prototype._generateMipmaps.call(fakeWebGPU, texture);
        }
    });

    if (perFaceMipGen) {
        const fakeWebGPU = {
            _renderEncoder: {},
            _lazyClearTarget: null,
            _endCurrentRenderPass: () => {},
            _textureHelper: { generateMipmaps: helperGenerateMipmaps, generateCubeMipmaps: helperGenerateCubeMipmaps },
        };
        vi.spyOn(engine, "_generateCubeFaceMipmaps").mockImplementation((texture: InternalTexture, faceIndex: number) =>
            ThinWebGPUEngine.prototype._generateCubeFaceMipmaps.call(fakeWebGPU, texture, faceIndex)
        );
    }

    let snapshotRendering: WebGPUSnapshotRendering | undefined;
    if (options?.withSnapshotRendering) {
        const fakeBundleList: any = {
            isEmpty: true,
            numDrawCalls: 0,
            clone: () => ({ run: vi.fn(), numDrawCalls: 0 }),
            reset: vi.fn(),
        };
        snapshotRendering = new WebGPUSnapshotRendering(engine as any, Constants.SNAPSHOTRENDERING_STANDARD, fakeBundleList);
        Object.defineProperty(engine, "snapshotRendering", {
            get: () => snapshotRendering!.enabled,
            set: (activate: boolean) => {
                snapshotRendering!.enabled = activate;
            },
            configurable: true,
        });
    }

    const originalCreateCube = engine.createRenderTargetCubeTexture.bind(engine);
    vi.spyOn(engine, "createRenderTargetCubeTexture").mockImplementation((size, opts) => {
        const wrapper = originalCreateCube(size, opts);
        if (!wrapper.texture) {
            const cubeInternal = new InternalTexture(engine, InternalTextureSource.RenderTarget);
            cubeInternal.baseWidth = size;
            cubeInternal.baseHeight = size;
            cubeInternal.width = size;
            cubeInternal.height = size;
            cubeInternal.isReady = true;
            cubeInternal.isCube = true;
            cubeInternal.samples = 1;
            cubeInternal.generateMipMaps = opts?.generateMipMaps ?? true;
            cubeInternal._hardwareTexture = { underlyingResource: {} } as any;
            wrapper.setTextures(cubeInternal);
        }
        return wrapper;
    });

    const rtt = new RenderTargetTexture("cubeRtt", 64, scene, options?.generateMipMaps ?? true, true, Constants.TEXTURETYPE_UNSIGNED_BYTE, true);

    const bindFramebufferSpy = vi.spyOn(engine, "bindFramebuffer");
    const unBindFramebufferSpy = vi.spyOn(engine, "unBindFramebuffer");
    const objectRenderSpy = vi.spyOn((rtt as any)._objectRenderer, "render");

    return {
        engine,
        scene,
        rtt,
        snapshotRendering,
        bindFramebufferSpy,
        unBindFramebufferSpy,
        objectRenderSpy,
        generateMipMapsForCubemapSpy,
        helperGenerateMipmaps,
        helperGenerateCubeMipmaps,
        dispose: () => {
            rtt.dispose();
            scene.dispose();
            engine.dispose();
        },
    };
}

describe("Single-face cubemap rendering and WebGPU single-face mipgen", () => {
    it("ThinWebGPUEngine._generateCubeFaceMipmaps updates only the requested integer cube face and rejects fractional/out-of-range indices", () => {
        const { engine, generateMipmaps, generateCubeMipmaps } = createWebGPUCubeMipEngine();
        const hw = {};
        const cubeTex = { isCube: true, is3D: false, width: 64, height: 64, depth: 1, _hardwareTexture: hw } as any;
        const nonCubeTex = { isCube: false, is3D: false, width: 64, height: 64, depth: 1, _hardwareTexture: hw } as any;

        expect(engine._generateCubeFaceMipmaps(cubeTex, 3)).toBe(true);
        expect(generateMipmaps).toHaveBeenCalledTimes(1);
        expect(generateMipmaps).toHaveBeenCalledWith(hw, 7, 3, (engine as any)._renderEncoder);
        expect(generateCubeMipmaps).not.toHaveBeenCalled();

        // Normalize -0 to 0.
        expect(engine._generateCubeFaceMipmaps(cubeTex, -0)).toBe(true);
        expect(Object.is(generateMipmaps.mock.calls[1][2], 0)).toBe(true);

        // Fractional, out-of-range, non-finite, and non-cube inputs must be rejected without calling textureHelper.
        generateMipmaps.mockClear();
        for (const invalidFace of [2.5, -1, 6, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            expect(engine._generateCubeFaceMipmaps(cubeTex, invalidFace)).toBe(false);
        }
        expect(engine._generateCubeFaceMipmaps(nonCubeTex, 0)).toBe(false);
        expect(generateMipmaps).not.toHaveBeenCalled();
        expect(generateCubeMipmaps).not.toHaveBeenCalled();
    });

    it("keeps WebGPUEngine.generateMipmaps backward-compatible when passed directly to Array.prototype.forEach", () => {
        const { engine, generateMipmaps, generateCubeMipmaps } = createWebGPUCubeMipEngine();
        const cubeTextures = Array.from({ length: 7 }, (_, i) => ({
            isCube: true,
            is3D: false,
            width: 32,
            height: 32,
            depth: 1,
            _hardwareTexture: { id: i },
        })) as unknown as InternalTexture[];

        // Array.prototype.forEach passes (value, index, array); index 0..5 must NOT select a single cube face.
        cubeTextures.forEach(engine.generateMipmaps, engine);

        expect(generateCubeMipmaps).toHaveBeenCalledTimes(7);
        for (let i = 0; i < 7; i++) {
            expect(generateCubeMipmaps).toHaveBeenNthCalledWith(i + 1, { id: i }, 6, (engine as any)._renderEncoder);
        }
        expect(generateMipmaps).not.toHaveBeenCalled();
    });

    it("RenderTargetTexture.render() binds, draws, and regenerates mipmaps for only the chosen face on WebGPU, then restores 6-face rendering", () => {
        const harness = createCubeRttHarness({ perFaceMipGen: true, generateMipMaps: true });
        try {
            const observedBefore: number[] = [];
            const observedAfter: number[] = [];
            harness.rtt.onBeforeRenderObservable.add((face) => observedBefore.push(face));
            harness.rtt.onAfterRenderObservable.add((face) => observedAfter.push(face));

            // Single-face mode on face 3.
            harness.rtt._singleCubeFaceIndex = 3;
            harness.rtt.render();

            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(1);
            expect(harness.bindFramebufferSpy.mock.calls[0][1]).toBe(3);
            expect(harness.objectRenderSpy).toHaveBeenCalledTimes(1);
            expect(harness.objectRenderSpy).toHaveBeenCalledWith(3, true);
            expect(observedBefore).toEqual([3]);
            expect(observedAfter).toEqual([3]);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledWith(harness.rtt.getInternalTexture()!._hardwareTexture, 7, 3, expect.anything());
            expect(harness.helperGenerateCubeMipmaps).not.toHaveBeenCalled();
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            // Single-face mode on face 5 also regenerates only face 5 (not all 6).
            harness.bindFramebufferSpy.mockClear();
            harness.objectRenderSpy.mockClear();
            harness.helperGenerateMipmaps.mockClear();
            harness.rtt._singleCubeFaceIndex = 5;
            harness.rtt.render();

            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(1);
            expect(harness.bindFramebufferSpy.mock.calls[0][1]).toBe(5);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps.mock.calls[0][2]).toBe(5);
            expect(harness.helperGenerateCubeMipmaps).not.toHaveBeenCalled();
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            // Calling _flushCubeMipMaps() after WebGPU per-face mipgen is a no-op.
            harness.rtt._flushCubeMipMaps();
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            // Switching back to full mode draws all 6 faces and regenerates the cube once.
            harness.bindFramebufferSpy.mockClear();
            harness.objectRenderSpy.mockClear();
            harness.helperGenerateMipmaps.mockClear();
            observedBefore.length = 0;
            observedAfter.length = 0;

            harness.rtt._singleCubeFaceIndex = -1;
            harness.rtt.render();

            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(6);
            expect(harness.bindFramebufferSpy.mock.calls.map((c) => c[1])).toEqual([0, 1, 2, 3, 4, 5]);
            expect(harness.objectRenderSpy).toHaveBeenCalledTimes(6);
            expect(observedBefore).toEqual([0, 1, 2, 3, 4, 5]);
            expect(observedAfter).toEqual([0, 1, 2, 3, 4, 5]);
            expect(harness.helperGenerateMipmaps).not.toHaveBeenCalled();
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateCubeMipmaps).toHaveBeenCalledTimes(1);
        } finally {
            harness.dispose();
        }
    });

    it("falls back to the stable six-face path across a WebGPU snapshot record/replay boundary when rotating faces", () => {
        const harness = createCubeRttHarness({ perFaceMipGen: true, generateMipMaps: true, withSnapshotRendering: true });
        const probe = new ReflectionProbe("probe", 64, harness.scene, true);
        try {
            if (probe.cubeTexture.getInternalTexture()) {
                probe.cubeTexture.getInternalTexture()!._hardwareTexture = { underlyingResource: {} } as any;
            }
            const boundFaces: number[] = [];
            harness.bindFramebufferSpy.mockImplementation((_rt, faceIndex) => {
                if (faceIndex !== undefined) {
                    boundFaces.push(faceIndex);
                }
            });

            // Enable snapshot rendering (enters record mode).
            harness.engine.snapshotRendering = true;
            expect(harness.snapshotRendering!.record).toBe(true);
            expect(harness.snapshotRendering!.play).toBe(false);

            // Frame 1 (record): probe requests single face 0, but snapshot mode keeps all 6 faces.
            probe.cubeTexture._singleCubeFaceIndex = 0;
            probe.cubeTexture.render();
            expect(boundFaces).toEqual([0, 1, 2, 3, 4, 5]);
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps).not.toHaveBeenCalled();

            // Transition across record -> replay boundary.
            harness.snapshotRendering!.endFrame();
            expect(harness.snapshotRendering!.record).toBe(false);
            expect(harness.snapshotRendering!.play).toBe(true);

            // Frame 2 (replay): caller rotates face to 1, snapshot mode still executes all 6 faces consistently.
            boundFaces.length = 0;
            harness.generateMipMapsForCubemapSpy.mockClear();
            probe.cubeTexture._singleCubeFaceIndex = 1;
            probe.cubeTexture.render();
            expect(boundFaces).toEqual([0, 1, 2, 3, 4, 5]);
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps).not.toHaveBeenCalled();

            // Once snapshot rendering is disabled, single-face amortization resumes.
            harness.engine.snapshotRendering = false;
            boundFaces.length = 0;
            harness.generateMipMapsForCubemapSpy.mockClear();
            probe.cubeTexture._singleCubeFaceIndex = 2;
            probe.cubeTexture.render();
            expect(boundFaces).toEqual([2]);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps.mock.calls[0][2]).toBe(2);
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();
        } finally {
            probe.dispose();
            harness.dispose();
        }
    });

    it("captures the draw mode in _render so onAfterRenderObservable mutations only affect the next render", () => {
        const harness = createCubeRttHarness({ perFaceMipGen: true, generateMipMaps: true });
        try {
            // Case 1: observer resets face 2 -> -1 during face 2 render; face 2 must still generate its mips.
            const obs1 = harness.rtt.onAfterRenderObservable.add(() => {
                harness.rtt._singleCubeFaceIndex = -1;
            });
            harness.rtt._singleCubeFaceIndex = 2;
            harness.rtt.render();
            harness.rtt.onAfterRenderObservable.remove(obs1);

            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps.mock.calls[0][2]).toBe(2);
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            // Next render sees the mutated -1 and renders all 6 faces.
            harness.bindFramebufferSpy.mockClear();
            harness.helperGenerateMipmaps.mockClear();
            harness.rtt.render();
            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(6);
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps).not.toHaveBeenCalled();

            // Case 2: observer resets face 5 -> -1 during face 5 render; face 5 must regenerate ONLY face 5, not all 6.
            harness.bindFramebufferSpy.mockClear();
            harness.generateMipMapsForCubemapSpy.mockClear();
            harness.helperGenerateMipmaps.mockClear();
            const obs2 = harness.rtt.onAfterRenderObservable.add(() => {
                harness.rtt._singleCubeFaceIndex = -1;
            });
            harness.rtt._singleCubeFaceIndex = 5;
            harness.rtt.render();
            harness.rtt.onAfterRenderObservable.remove(obs2);

            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps.mock.calls[0][2]).toBe(5);
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            // Case 3: observer sets face 2 during full 6-face render; current render finishes all 6 faces and regenerates once at face 5.
            harness.bindFramebufferSpy.mockClear();
            harness.generateMipMapsForCubemapSpy.mockClear();
            harness.helperGenerateMipmaps.mockClear();
            const obs3 = harness.rtt.onAfterRenderObservable.add((face) => {
                if (face === 2) {
                    harness.rtt._singleCubeFaceIndex = 2;
                }
            });
            harness.rtt._singleCubeFaceIndex = -1;
            harness.rtt.render();
            harness.rtt.onAfterRenderObservable.remove(obs3);

            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(6);
            expect(harness.helperGenerateMipmaps).not.toHaveBeenCalled();
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);

            // Next render uses the newly selected face 2.
            harness.bindFramebufferSpy.mockClear();
            harness.generateMipMapsForCubemapSpy.mockClear();
            harness.rtt.render();
            expect(harness.bindFramebufferSpy).toHaveBeenCalledTimes(1);
            expect(harness.bindFramebufferSpy.mock.calls[0][1]).toBe(2);
            expect(harness.helperGenerateMipmaps).toHaveBeenCalledTimes(1);
            expect(harness.helperGenerateMipmaps.mock.calls[0][2]).toBe(2);
        } finally {
            harness.dispose();
        }
    });

    it("falls back to full 6-face rendering for fractional or out-of-range _singleCubeFaceIndex values", () => {
        const harness = createCubeRttHarness({ perFaceMipGen: true, generateMipMaps: true });
        try {
            const invalidValues = [2.5, -1, 6, Number.NaN, Number.POSITIVE_INFINITY];
            for (const value of invalidValues) {
                harness.bindFramebufferSpy.mockClear();
                harness.objectRenderSpy.mockClear();
                harness.helperGenerateMipmaps.mockClear();
                harness.generateMipMapsForCubemapSpy.mockClear();

                harness.rtt._singleCubeFaceIndex = value;
                harness.rtt.render();

                expect(harness.bindFramebufferSpy.mock.calls.map((c) => c[1])).toEqual([0, 1, 2, 3, 4, 5]);
                expect(harness.objectRenderSpy.mock.calls.map((c) => c[0])).toEqual([0, 1, 2, 3, 4, 5]);
                expect(harness.helperGenerateMipmaps).not.toHaveBeenCalled();
                expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
            }
        } finally {
            harness.dispose();
        }
    });

    it("handles WebGL ordered 0..5 sweeps and explicit _flushCubeMipMaps() for partial or repeated single-face updates", () => {
        const harness = createCubeRttHarness({ perFaceMipGen: false, generateMipMaps: true });
        try {
            // Ordered sweep 0..4 defers mipgen until face 5.
            for (let face = 0; face < 5; face++) {
                harness.rtt._singleCubeFaceIndex = face;
                harness.rtt.render();
            }
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            // Completing face 5 regenerates cubemap mipmaps once.
            harness.rtt._singleCubeFaceIndex = 5;
            harness.rtt.render();
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);

            // Flushing right after face 5 is a no-op (already up to date).
            harness.rtt._flushCubeMipMaps();
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);

            // Repeatedly updating face 2 (or a partial refresh 0, 1 after face 5) marks mips dirty until flushed.
            harness.generateMipMapsForCubemapSpy.mockClear();
            harness.rtt._singleCubeFaceIndex = 2;
            harness.rtt.render();
            harness.rtt.render();
            expect(harness.generateMipMapsForCubemapSpy).not.toHaveBeenCalled();

            harness.rtt._flushCubeMipMaps();
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledWith(harness.rtt.getInternalTexture(), true);

            // Subsequent flush without another draw is a no-op.
            harness.rtt._flushCubeMipMaps();
            expect(harness.generateMipMapsForCubemapSpy).toHaveBeenCalledTimes(1);
        } finally {
            harness.dispose();
        }
    });
});
