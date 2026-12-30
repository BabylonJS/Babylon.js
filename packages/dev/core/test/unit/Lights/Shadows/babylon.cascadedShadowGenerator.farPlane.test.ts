import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";

import "core/Lights/Shadows/shadowGeneratorSceneComponent";
// Pre-load the shader modules the shadow map imports when it creates its effects.
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";

describe("CascadedShadowGenerator and the far plane of the camera", () => {
    const ShadowMapSize = 1024;
    // the cascades are snapped to the texels of the shadow map
    const Texel = 2 / ShadowMapSize;
    const ShadowMaxZ = 50;

    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 512, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine._features.supportCSM = true;
        // NullEngine cannot allocate the depth texture CSM requests for its shadow map.
        vi.spyOn(engine, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.DepthStencil));
        scene = new Scene(engine);
        camera = new FreeCamera("camera", new Vector3(0, 2, 0), scene);
        camera.setTarget(new Vector3(0.3, 1.8, 1));
        camera.minZ = 0.01;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function CreateShadows(): CascadedShadowGenerator {
        const light = new DirectionalLight("sun", new Vector3(0.55, -1, 0.35), scene);
        const shadows = new CascadedShadowGenerator(ShadowMapSize, light);
        shadows.shadowMaxZ = ShadowMaxZ;
        shadows.addShadowCaster(CreateBox("caster", { size: 1 }, scene));
        return shadows;
    }

    // Computes the cascades as the shadow map does before it renders
    function ComputeCascades(shadows: CascadedShadowGenerator): Matrix[] {
        scene.updateTransformMatrix(true);
        const shadowMap = shadows.getShadowMap()!;
        shadowMap.onBeforeBindObservable.notifyObservers(shadowMap);
        return [0, 1, 2, 3].map((cascade) => shadows.getCascadeTransformMatrix(cascade)!.clone());
    }

    // The view depths where each cascade starts and ends
    function Breaks(shadows: CascadedShadowGenerator): Array<[number, number]> {
        const ends: number[] = (shadows as any)._viewSpaceFrustumsZ;
        const lengths: number[] = (shadows as any)._frustumLengths;
        return ends.map((end, cascade) => [end - lengths[cascade], end]);
    }

    // The corners of the part of the camera's view between two view depths, from its field of view or its orthographic bounds
    function SliceCorners(near: number, far: number): Vector3[] {
        const toWorld = Matrix.Invert(camera.getViewMatrix());
        const tanY = Math.tan(camera.fov / 2);
        const tanX = tanY * engine.getAspectRatio(camera);
        const corners: Vector3[] = [];
        for (const depth of [near, far]) {
            for (const x of [-1, 1]) {
                for (const y of [-1, 1]) {
                    const point =
                        camera.mode === Camera.ORTHOGRAPHIC_CAMERA
                            ? new Vector3(x > 0 ? camera.orthoRight! : camera.orthoLeft!, y > 0 ? camera.orthoTop! : camera.orthoBottom!, depth)
                            : new Vector3(x * tanX * depth, y * tanY * depth, depth);
                    corners.push(Vector3.TransformCoordinates(point, toWorld));
                }
            }
        }
        return corners;
    }

    // Each cascade holds its slice of the view, and is fitted to it: the slice reaches the bounds of the cascade. The slices end at the
    // far plane the camera renders with, when it is nearer than the breaks.
    function ExpectCascadesFitTheirSlices(shadows: CascadedShadowGenerator, cascades: Matrix[], farPlane = Infinity): void {
        Breaks(shadows).forEach(([near, far], cascade) => {
            let extentX = 0,
                extentY = 0;
            for (const corner of SliceCorners(Math.min(near, farPlane), Math.min(far, farPlane))) {
                const position = Vector3.TransformCoordinates(corner, cascades[cascade]);
                extentX = Math.max(extentX, Math.abs(position.x));
                extentY = Math.max(extentY, Math.abs(position.y));
            }
            expect(extentX, `cascade ${cascade}`).toBeGreaterThanOrEqual(1 - 2 * Texel);
            expect(extentX, `cascade ${cascade}`).toBeLessThanOrEqual(1 + 2 * Texel);
            expect(extentY, `cascade ${cascade}`).toBeGreaterThanOrEqual(1 - 2 * Texel);
            expect(extentY, `cascade ${cascade}`).toBeLessThanOrEqual(1 + 2 * Texel);
        });
    }

    it.each([
        ["a finite far plane far beyond shadowMaxZ", { maxZ: 1e5 }],
        ["a finite far plane too far to invert", { maxZ: 1e6 }],
        ["a far plane ignored by the camera", { maxZ: 1e4, ignoreCameraMaxZ: true }],
        ["a reverse depth buffer", { maxZ: 1e5, reverseDepth: true }],
        ["a [0, 1] NDC depth range", { maxZ: 1e5, ndcHalfZRange: true }],
        ["an infinite far plane", { maxZ: 0 }],
        ["a far plane at shadowMaxZ", { maxZ: ShadowMaxZ }],
        ["an orthographic camera", { maxZ: 1e5, orthographic: true }],
    ])(
        "fits the cascades to the view with %s",
        (_name, options: { maxZ: number; ignoreCameraMaxZ?: boolean; reverseDepth?: boolean; ndcHalfZRange?: boolean; orthographic?: boolean }) => {
            engine.useReverseDepthBuffer = !!options.reverseDepth;
            if (options.ndcHalfZRange) {
                (engine as { isNDCHalfZRange: boolean }).isNDCHalfZRange = true;
            }
            if (options.orthographic) {
                camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
                camera.orthoLeft = -10;
                camera.orthoRight = 10;
                camera.orthoBottom = -5;
                camera.orthoTop = 5;
            }
            camera.maxZ = options.maxZ;
            camera.ignoreCameraMaxZ = !!options.ignoreCameraMaxZ;
            const shadows = CreateShadows();

            const cascades = ComputeCascades(shadows);

            expect(Breaks(shadows)[3][1]).toBeCloseTo(ShadowMaxZ, 4);
            ExpectCascadesFitTheirSlices(shadows, cascades);
        }
    );

    it("does not extend the cascades beyond a far plane nearer than shadowMaxZ", () => {
        camera.maxZ = 1e5;
        const shadows = CreateShadows();
        camera.maxZ = 30;
        shadows.splitFrustum();
        scene.updateTransformMatrix(true);
        let projectionChanges = 0;
        camera.onProjectionMatrixChangedObservable.add(() => projectionChanges++);

        const shadowMap = shadows.getShadowMap()!;
        shadowMap.onBeforeBindObservable.notifyObservers(shadowMap);

        // the camera's own projection already ends where the cascades end
        expect(projectionChanges).toBe(0);
        expect(Breaks(shadows)[3][1]).toBeCloseTo(30, 4);
        ExpectCascadesFitTheirSlices(
            shadows,
            [0, 1, 2, 3].map((cascade) => shadows.getCascadeTransformMatrix(cascade)!)
        );
    });

    // The breaks come from the camera's clip range, but the camera renders with a projection of its own that ends at 1: the first
    // cascade ends there, and the others, wholly beyond it, are fitted to the far plane
    it("does not extend the cascades beyond the far plane of a frozen projection nearer than the breaks", () => {
        camera.maxZ = 100;
        camera.freezeProjectionMatrix(Matrix.PerspectiveFovLH(camera.fov, engine.getAspectRatio(camera), camera.minZ, 1));
        const shadows = CreateShadows();

        const cascades = ComputeCascades(shadows);

        expect(Breaks(shadows)[0][1]).toBeGreaterThan(1);
        expect(Breaks(shadows)[3][1]).toBeCloseTo(ShadowMaxZ, 4);
        for (const cascade of cascades) {
            expect(cascade.m.every((value) => Number.isFinite(value))).toBe(true);
        }
        ExpectCascadesFitTheirSlices(shadows, cascades, 1);
    });

    it.each([
        ["a finite far plane", 1e5, false],
        ["an infinite far plane", 0, false],
        ["a far plane ignored by the camera", 1e4, true],
    ])("leaves the camera untouched with %s", (_name, maxZ, ignoreCameraMaxZ) => {
        camera.maxZ = maxZ;
        camera.ignoreCameraMaxZ = ignoreCameraMaxZ;
        const shadows = CreateShadows();
        scene.updateTransformMatrix(true);
        // an offset made in place, as temporal antialiasing jitters the projection
        const m = camera.getProjectionMatrix().m;
        camera.getProjectionMatrix().setRowFromFloats(2, m[8] + 0.001, m[9] - 0.002, m[10], m[11]);
        const projection = camera.getProjectionMatrix().clone();
        let projectionChanges = 0;
        camera.onProjectionMatrixChangedObservable.add(() => projectionChanges++);

        const shadowMap = shadows.getShadowMap()!;
        shadowMap.onBeforeBindObservable.notifyObservers(shadowMap);

        expect(projectionChanges).toBe(0);
        expect(camera.maxZ).toBe(maxZ);
        expect(camera.ignoreCameraMaxZ).toBe(ignoreCameraMaxZ);
        expect(camera.getProjectionMatrix().m[8]).toBeCloseTo(0.001, 6);
        expect(camera.getProjectionMatrix().m).toEqual(projection.m);
    });

    it.each([
        ["setMinMaxDistance(0, 0)", (shadows: CascadedShadowGenerator) => shadows.setMinMaxDistance(0, 0)],
        ["shadowMaxZ at the near plane", (shadows: CascadedShadowGenerator) => (shadows.shadowMaxZ = camera.minZ)],
    ])("keeps the cascades finite when they have no depth (%s)", (_name, configure) => {
        camera.maxZ = 1e5;
        const shadows = CreateShadows();
        configure(shadows);

        const cascades = ComputeCascades(shadows);

        expect(Breaks(shadows)[3][1]).toBeCloseTo(camera.minZ, 6);
        for (const cascade of cascades) {
            expect(cascade.m.every((value) => Number.isFinite(value))).toBe(true);
        }
    });
});
