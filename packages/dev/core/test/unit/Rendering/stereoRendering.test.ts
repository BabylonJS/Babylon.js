import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { GetMultiviewEyeLayers } from "core/Materials/materialHelper.functions";
import { type Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { sceneUboDeclarationWGSL } from "core/ShadersWGSL/ShadersInclude/sceneUboDeclaration";

import "core/Engines/Extensions/engine.multiview";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import "core/Shaders/background.fragment";
import "core/Shaders/background.vertex";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/openpbr.fragment";
import "core/Shaders/openpbr.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/pbr.vertex";
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";

// A stereo rig built the way WebXRCamera builds it: rig cameras with frozen, asymmetric per-eye projections (the outer half of each
// eye's field of view is wider), and the parent at the head with the left eye's projection. With multiview, the parent renders both
// eyes at once into a 2-view target.
interface IRig {
    parent: FreeCamera;
    left: TargetCamera;
    right: TargetCamera;
}

function OffCenterProjection(tanLeft: number, tanRight: number, tanUp: number, tanDown: number, near: number, far: number): Matrix {
    const m = new Float32Array(16);
    m[0] = 2 / (tanLeft + tanRight);
    m[8] = (tanLeft - tanRight) / (tanLeft + tanRight);
    m[5] = 2 / (tanUp + tanDown);
    m[9] = (tanDown - tanUp) / (tanUp + tanDown);
    m[10] = (far + near) / (far - near);
    m[11] = 1;
    m[14] = (-2 * far * near) / (far - near);
    return Matrix.FromArray(m);
}

function CreateRig(scene: Scene, multiview: boolean): IRig {
    const head = new Vector3(0, 1.6, 0);
    const near = 0.1;
    const far = 100;
    const tan = (degrees: number) => Math.tan((degrees * Math.PI) / 180);
    const projections = [OffCenterProjection(tan(50), tan(40), tan(45), tan(50), near, far), OffCenterProjection(tan(40), tan(50), tan(45), tan(50), near, far)];

    const parent = new FreeCamera("xr", head.clone(), scene);
    parent.minZ = near;
    parent.maxZ = far;
    parent.freezeProjectionMatrix(projections[0].clone());
    parent.cameraRigMode = Camera.RIG_MODE_CUSTOM;
    const [left, right] = [-1, 1].map((side, index) => {
        const eye = new TargetCamera(`eye${index}`, head.add(new Vector3(side * 0.032, 0, 0)), scene);
        eye.minZ = near;
        eye.maxZ = far;
        eye.isRigCamera = true;
        eye.rigParent = parent;
        eye.freezeProjectionMatrix(projections[index]);
        return eye;
    });
    parent._rigCameras = [left, right];
    if (multiview) {
        parent.outputRenderTarget = new MultiviewRenderTarget(scene, { width: 128, height: 128 });
        parent._renderingMultiview = true;
    }
    scene.activeCamera = parent;
    return { parent, left, right };
}

function CreateMesh(scene: Scene, material: Material): Mesh {
    const mesh = CreateBox("box", { size: 1 }, scene);
    mesh.material = material;
    return mesh;
}

function CompiledDefines(mesh: Mesh): string[] {
    const subMesh = mesh.subMeshes[0];
    mesh.material!.isReadyForSubMesh(mesh, subMesh);
    return subMesh.effect ? subMesh.effect.defines.split("\n").map((line) => line.trim()) : [];
}

describe("Stereo rendering", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        // what multiview implies (WebGL2): texture LOD and cascaded shadows
        engine.getCaps().textureLOD = true;
        engine._features.supportCSM = true;
        // NullEngine cannot allocate the depth texture CSM requests for its shadow map.
        vi.spyOn(engine, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.DepthStencil));
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    describe("materials", () => {
        it.each([
            ["OpenPBRMaterial", (s: Scene) => new OpenPBRMaterial("material", s)],
            ["BackgroundMaterial", (s: Scene) => new BackgroundMaterial("material", s)],
            ["PBRMaterial", (s: Scene) => new PBRMaterial("material", s)],
            ["StandardMaterial", (s: Scene) => new StandardMaterial("material", s)],
        ])("compiles %s for both eyes when the camera renders both eyes at once", (_name, create) => {
            CreateRig(scene, true);
            const mesh = CreateMesh(scene, create(scene));

            expect(CompiledDefines(mesh)).toContain("#define MULTIVIEW");
        });
    });

    describe("transform", () => {
        it("updates the right eye's view-projection when only the right eye moves", () => {
            const { left, right } = CreateRig(scene, true);
            scene.render();

            right.position.x += 0.01;
            right.getViewMatrix(true);
            scene.render();

            expect(scene._transformMatrixR.asArray()).toEqual(right.getViewMatrix().multiply(right.getProjectionMatrix()).asArray());
            expect(scene.getTransformMatrix().asArray()).toEqual(left.getViewMatrix().multiply(left.getProjectionMatrix()).asArray());
        });

        it("declares the uniforms of the WGSL scene struct in the multiview scene UBO", () => {
            Object.defineProperty(engine, "isWebGPU", { value: true });
            scene._createMultiviewUbo();

            const struct = sceneUboDeclarationWGSL.shader.slice(sceneUboDeclarationWGSL.shader.indexOf("struct Scene"), sceneUboDeclarationWGSL.shader.indexOf("};"));
            const members = [...struct.matchAll(/(\w+)\s*:\s*[\w<>]+\s*,/g)].map((match) => match[1]);
            expect(scene._multiviewSceneUbo!.getUniformNames()).toEqual(members);
        });
    });

    describe("cascaded shadows", () => {
        const ShadowMapSize = 512;
        // the cascades are snapped to the texels of the shadow map
        const Texel = 2 / ShadowMapSize;

        function CreateShadows(): CascadedShadowGenerator {
            const light = new DirectionalLight("sun", new Vector3(0.55, -1, 0.35), scene);
            light.position = new Vector3(-20, 40, -10);
            const shadows = new CascadedShadowGenerator(ShadowMapSize, light);
            shadows.shadowMaxZ = 20;
            shadows.addShadowCaster(CreateBox("caster", { size: 1 }, scene));
            return shadows;
        }

        // Computes the cascades as the shadow map does before it renders, for the camera the scene renders
        function ComputeCascades(shadows: CascadedShadowGenerator, camera: Camera): Matrix[] {
            scene.activeCamera = camera;
            const shadowMap = shadows.getShadowMap()!;
            shadowMap.onBeforeBindObservable.notifyObservers(shadowMap);
            return [0, 1, 2, 3].map((cascade) => shadows.getCascadeTransformMatrix(cascade)!.clone());
        }

        // The corners of the part of an eye's frustum between its near plane and a view depth
        function FrustumCorners(eye: Camera, depth: number): Vector3[] {
            const inverse = Matrix.Invert(eye.getTransformationMatrix());
            const corners: Vector3[] = [];
            for (const x of [-1, 1]) {
                for (const y of [-1, 1]) {
                    const nearCorner = Vector3.TransformCoordinates(new Vector3(x, y, -1), inverse);
                    const farCorner = Vector3.TransformCoordinates(new Vector3(x, y, 1), inverse);
                    const nearDepth = Vector3.TransformCoordinates(nearCorner, eye.getViewMatrix()).z;
                    const farDepth = Vector3.TransformCoordinates(farCorner, eye.getViewMatrix()).z;
                    corners.push(nearCorner, Vector3.Lerp(nearCorner, farCorner, (depth - nearDepth) / (farDepth - nearDepth)));
                }
            }
            return corners;
        }

        it.each([
            ["multiview", true],
            ["per eye", false],
        ])("covers the view of both eyes (%s)", (_name, multiview) => {
            const rig = CreateRig(scene, multiview);
            const shadows = CreateShadows();
            // the camera that renders: the parent with multiview, each eye in turn otherwise
            const cascades = ComputeCascades(shadows, multiview ? rig.parent : rig.left);

            // the first cascade holds the part of each eye's frustum up to its break
            const firstBreak: number = (shadows as any)._viewSpaceFrustumsZ[0];
            for (const eye of [rig.left, rig.right]) {
                for (const corner of FrustumCorners(eye, firstBreak)) {
                    const position = Vector3.TransformCoordinates(corner, cascades[0]);
                    expect(Math.abs(position.x)).toBeLessThanOrEqual(1 + Texel);
                    expect(Math.abs(position.y)).toBeLessThanOrEqual(1 + Texel);
                }
            }
        });

        it("gives both eyes the same cascades, whichever camera of the rig renders", () => {
            const rig = CreateRig(scene, false);
            const shadows = CreateShadows();

            const fromParent = ComputeCascades(shadows, rig.parent);
            const fromLeft = ComputeCascades(shadows, rig.left);
            const fromRight = ComputeCascades(shadows, rig.right);

            for (let cascade = 0; cascade < fromParent.length; cascade++) {
                expect(fromLeft[cascade].asArray()).toEqual(fromParent[cascade].asArray());
                expect(fromRight[cascade].asArray()).toEqual(fromParent[cascade].asArray());
            }
        });
    });

    describe("render targets of the scene's camera", () => {
        function CreateTarget(): RenderTargetTexture {
            const target = new RenderTargetTexture("background", 64, scene, true);
            target.renderList = [CreateBox("wall", { size: 1 }, scene)];
            return target;
        }

        function RenderAndRecordPasses(target: RenderTargetTexture): Array<{ camera: Camera | null; multiviewUbo: boolean }> {
            const passes: Array<{ camera: Camera | null; multiviewUbo: boolean }> = [];
            const observer = target.onBeforeRenderObservable.add(() => {
                passes.push({ camera: scene.activeCamera, multiviewUbo: scene.getSceneUniformBuffer().getUniformNames().includes("viewProjectionR") });
            });
            target.render();
            target.onBeforeRenderObservable.remove(observer);
            return passes;
        }

        it("renders the view of each eye, in a layer, when a material samples it per eye in multiview", () => {
            const rig = CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();

            expect(GetMultiviewEyeLayers(target, true)).toBeNull();
            const passes = RenderAndRecordPasses(target);

            expect(passes).toEqual([
                { camera: rig.left, multiviewUbo: false },
                { camera: rig.right, multiviewUbo: false },
            ]);
            expect(GetMultiviewEyeLayers(target, true)?.getInternalTexture()).toBe(target._eyeLayersTexture!.getInternalTexture());
            expect(target._eyeLayersTexture!.getInternalTexture()!.width).toBe(64);
            expect((target as any)._eyeLayers.renderTarget.layers).toBe(2);
            expect(scene.activeCamera).toBe(rig.parent);
        });

        it("renders the view of the left eye in multiview otherwise", () => {
            const rig = CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();

            expect(RenderAndRecordPasses(target)).toEqual([{ camera: rig.left, multiviewUbo: false }]);
            expect(target._eyeLayersTexture).toBeNull();
        });

        it("renders every layer of a texture array (a cascaded shadow map) with the view of the left eye in multiview", () => {
            const rig = CreateRig(scene, true);
            const target = new RenderTargetTexture("cascades", { width: 64, height: 64, layers: 3 }, scene);
            target.renderList = [CreateBox("caster", { size: 1 }, scene)];
            // as a WebGL engine creates it (NullEngine does not flag texture arrays)
            target.getInternalTexture()!.is2DArray = true;
            scene.updateTransformMatrix();
            GetMultiviewEyeLayers(target, true);

            expect(RenderAndRecordPasses(target)).toEqual([
                { camera: rig.left, multiviewUbo: false },
                { camera: rig.left, multiviewUbo: false },
                { camera: rig.left, multiviewUbo: false },
            ]);
            expect(target._eyeLayersTexture).toBeNull();
        });

        it("renders the view of the camera when it renders one eye at a time", () => {
            const rig = CreateRig(scene, false);
            const target = CreateTarget();
            scene.activeCamera = rig.right;
            GetMultiviewEyeLayers(target, true);

            expect(RenderAndRecordPasses(target)).toEqual([{ camera: rig.right, multiviewUbo: false }]);
            expect(target._eyeLayersTexture).toBeNull();
        });

        it("renders the view of each eye in turn when the camera renders one eye at a time (WebGPU, WebXR without multiview)", () => {
            const rig = CreateRig(scene, false);
            const target = CreateTarget();
            const glass = new PBRMaterial("glass", scene);
            glass.subSurface.isRefractionEnabled = true;
            glass.subSurface.refractionTexture = target;
            const mesh = CreateMesh(scene, glass);
            mesh.position.set(0, 1.6, 2);
            const passes: Array<Camera | null> = [];
            target.onBeforeRenderObservable.add(() => passes.push(scene.activeCamera));
            // the first frame computes the world matrices the eyes cull with
            scene.render();
            passes.length = 0;

            scene.render();

            expect(passes).toEqual([rig.left, rig.right]);
            expect(target._eyeLayersTexture).toBeNull();
            scene.activeCamera = rig.left;
            const defines = CompiledDefines(mesh);
            expect(defines).not.toContain("#define MULTIVIEW");
            expect(defines).not.toContain("#define SS_REFRACTIONMAP_EYE_LAYERS");
        });

        it("keeps the scene UBO of single views across its passes in multiview", () => {
            CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();
            const singleViewUbo = scene._singleViewSceneUbo;
            GetMultiviewEyeLayers(target, true);

            target.render();

            expect(scene._singleViewSceneUbo).toBe(singleViewUbo);
            expect(scene._singleViewSceneUbo).not.toBe(scene._multiviewSceneUbo);
        });

        it.each([
            [
                "OpenPBRMaterial",
                "REFRACTED_BACKGROUND_EYE_LAYERS",
                (s: Scene, target: RenderTargetTexture) => {
                    const material = new OpenPBRMaterial("glass", s);
                    material.transmissionWeight = 1;
                    material.backgroundRefractionTexture = target;
                    return material;
                },
            ],
            [
                "PBRMaterial",
                "SS_REFRACTIONMAP_EYE_LAYERS",
                (s: Scene, target: RenderTargetTexture) => {
                    const material = new PBRMaterial("glass", s);
                    material.subSurface.isRefractionEnabled = true;
                    material.subSurface.refractionTexture = target;
                    return material;
                },
            ],
        ])("makes %s sample the view of each eye from the layers in multiview", (_name, define, create) => {
            CreateRig(scene, true);
            const target = CreateTarget();
            const mesh = CreateMesh(scene, create(scene, target));
            scene.updateTransformMatrix();

            // the material asks for the layers; the target renders them the next time it renders
            expect(CompiledDefines(mesh)).not.toContain(`#define ${define}`);
            target.render();

            const defines = CompiledDefines(mesh);
            expect(defines).toContain("#define MULTIVIEW");
            expect(defines).toContain(`#define ${define}`);
        });
    });
});
