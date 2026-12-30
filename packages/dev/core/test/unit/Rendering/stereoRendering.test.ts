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
import { Frustum } from "core/Maths/math.frustum";
import { Constants } from "core/Engines/constants";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { sceneUboDeclaration } from "core/Shaders/ShadersInclude/sceneUboDeclaration";
import { sceneUboDeclarationWGSL } from "core/ShadersWGSL/ShadersInclude/sceneUboDeclaration";
import { type UniformBuffer } from "core/Materials/uniformBuffer";
import { type Effect } from "core/Materials/effect";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

import { ProcessEffectWGSL, TextureViewDimension } from "../Materials/helpers/effectWGSL";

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
import "core/Shaders/pass.fragment";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { Plane } from "core/Maths/math.plane";
import "core/ShadersWGSL/openpbr.fragment";
import "core/ShadersWGSL/openpbr.vertex";
import "core/ShadersWGSL/pbr.fragment";
import "core/ShadersWGSL/pbr.vertex";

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

interface IEyeOptions {
    near: number;
    far: number;
    // rotation about the vertical axis (a canted display)
    yaw: number;
}

const DefaultEyes: IEyeOptions[] = [
    { near: 0.1, far: 100, yaw: 0 },
    { near: 0.1, far: 100, yaw: 0 },
];

function CreateRig(scene: Scene, multiview: boolean, eyeOptions = DefaultEyes): IRig {
    const head = new Vector3(0, 1.6, 0);
    const near = eyeOptions[0].near;
    const far = eyeOptions[0].far;
    const tan = (degrees: number) => Math.tan((degrees * Math.PI) / 180);
    const projections = [
        OffCenterProjection(tan(50), tan(40), tan(45), tan(50), eyeOptions[0].near, eyeOptions[0].far),
        OffCenterProjection(tan(40), tan(50), tan(45), tan(50), eyeOptions[1].near, eyeOptions[1].far),
    ];

    const parent = new FreeCamera("xr", head.clone(), scene);
    parent.minZ = near;
    parent.maxZ = far;
    parent.freezeProjectionMatrix(projections[0].clone());
    parent.cameraRigMode = Camera.RIG_MODE_CUSTOM;
    const [left, right] = [-1, 1].map((side, index) => {
        const eye = new TargetCamera(`eye${index}`, head.add(new Vector3(side * 0.032, 0, 0)), scene);
        eye.minZ = eyeOptions[index].near;
        eye.maxZ = eyeOptions[index].far;
        eye.rotation.y = eyeOptions[index].yaw;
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

        // The right plane of the frustum: the right eye's when both eyes are set
        function RightPlane(view: Matrix, projection: Matrix): number[] {
            const plane = Frustum.GetPlanes(view.multiply(projection))[3];
            return [plane.normal.x, plane.normal.y, plane.normal.z, plane.d];
        }

        function SceneRightPlane(): number[] {
            const plane = scene.frustumPlanes[3];
            return [plane.normal.x, plane.normal.y, plane.normal.z, plane.d];
        }

        it("writes the UBO and the frustum of the views set when only the number of views changes", () => {
            const { left, right } = CreateRig(scene, true);
            scene._createMultiviewUbo();
            const [viewL, projectionL, viewR, projectionR] = [left.getViewMatrix(), left.getProjectionMatrix(), right.getViewMatrix(), right.getProjectionMatrix()];
            const singleViewUpdate = vi.spyOn(scene._singleViewSceneUbo, "updateMatrix");
            const multiviewUpdate = vi.spyOn(scene._multiviewSceneUbo!, "updateMatrix");
            scene.setTransformMatrix(viewL, projectionL, viewR, projectionR);

            // the same left eye, alone
            singleViewUpdate.mockClear();
            scene.setTransformMatrix(viewL, projectionL);
            expect(scene.getSceneUniformBuffer()).toBe(scene._singleViewSceneUbo);
            expect(singleViewUpdate).toHaveBeenCalledWith("viewProjection", scene.getTransformMatrix());
            expect(SceneRightPlane()).toEqual(RightPlane(viewL, projectionL));

            // both eyes again, with the same matrices
            multiviewUpdate.mockClear();
            scene.setTransformMatrix(viewL, projectionL, viewR, projectionR);
            expect(scene.getSceneUniformBuffer()).toBe(scene._multiviewSceneUbo);
            expect(multiviewUpdate).toHaveBeenCalledWith("viewProjectionR", scene._transformMatrixR);
            expect(SceneRightPlane()).toEqual(RightPlane(viewR, projectionR));
        });

        it("sets both views again after a render target renders in multiview", () => {
            const { left, right } = CreateRig(scene, true);
            scene._createMultiviewUbo();
            scene.updateTransformMatrix();
            const target = new RenderTargetTexture("target", 64, scene);
            target.renderList = [CreateBox("wall", { size: 1 }, scene)];

            // as an observer of the camera can before the meshes of the camera are selected
            target.render();

            expect(scene.getSceneUniformBuffer()).toBe(scene._multiviewSceneUbo);
            expect(scene.getTransformMatrix().asArray()).toEqual(left.getViewMatrix().multiply(left.getProjectionMatrix()).asArray());
            expect(scene._transformMatrixR.asArray()).toEqual(right.getViewMatrix().multiply(right.getProjectionMatrix()).asArray());
            expect(SceneRightPlane()).toEqual(RightPlane(right.getViewMatrix(), right.getProjectionMatrix()));
        });

        it("reports multiview only while uniform buffers are used", () => {
            const caps = engine.getCaps();
            const multiview = caps.multiview;
            // a WebGL2 engine whose uniform buffers are disabled after it is created
            const supportsUniformBuffers = vi.spyOn(engine, "supportsUniformBuffers", "get");

            supportsUniformBuffers.mockReturnValue(false);
            engine.disableUniformBuffers = true;
            expect(caps.multiview).toBeNull();

            supportsUniformBuffers.mockReturnValue(true);
            engine.disableUniformBuffers = false;
            expect(caps.multiview).toBe(multiview);
        });

        it("declares the uniforms of the WGSL scene struct in the multiview scene UBO", () => {
            Object.defineProperty(engine, "isWebGPU", { value: true });
            scene._createMultiviewUbo();

            const struct = sceneUboDeclarationWGSL.shader.slice(sceneUboDeclarationWGSL.shader.indexOf("struct Scene"), sceneUboDeclarationWGSL.shader.indexOf("};"));
            const members = [...struct.matchAll(/(\w+)\s*:\s*[\w<>]+\s*,/g)].map((match) => match[1]);
            expect(scene._multiviewSceneUbo!.getUniformNames()).toEqual(members);
        });

        // The value of a uniform of a UBO, as last written
        function UboValue(ubo: UniformBuffer, name: string, size: number): number[] {
            const location = (ubo as any)._uniformLocations[name] as number;
            return Array.from(ubo.getData().subarray(location, location + size));
        }

        function Rounded(values: ArrayLike<number>): number[] {
            // (without negative zeros)
            return Array.from(values, (value) => Math.round(value * 1e5) / 1e5 + 0);
        }

        it("declares the uniforms of the GLSL scene block in the scene UBOs, in their order", () => {
            const block = sceneUboDeclaration.shader.slice(sceneUboDeclaration.shader.indexOf("uniform Scene"), sceneUboDeclaration.shader.indexOf("};"));
            const members = (multiview: boolean) => {
                // the members declared for the views of both eyes are inside the MULTIVIEW block
                const source = multiview ? block : block.replace(/#ifdef MULTIVIEW[\s\S]*?#endif/g, "");
                return [...source.matchAll(/\b(?:mat4|vec4)\s+(\w+)\s*;/g)].map((match) => match[1]);
            };
            scene._createMultiviewUbo();

            expect(scene._multiviewSceneUbo!.getUniformNames()).toEqual(members(true));
            expect(scene.createSceneUniformBuffer("scene", { forceMono: true }).getUniformNames()).toEqual(members(false));
        });

        it("writes the view data of each eye, and the position of each eye, to the multiview scene UBO", () => {
            const { parent, left, right } = CreateRig(scene, true);
            // eyes looking in different directions (a canted display), with different projections
            right.rotation.y = 0.1;
            scene._createMultiviewUbo();
            scene.updateTransformMatrix();
            const ubo = scene.finalizeSceneUbo();

            expect(ubo).toBe(scene._multiviewSceneUbo);
            expect(Rounded(UboValue(ubo, "view", 16))).toEqual(Rounded(left.getViewMatrix().asArray()));
            expect(Rounded(UboValue(ubo, "viewR", 16))).toEqual(Rounded(right.getViewMatrix().asArray()));
            expect(Rounded(UboValue(ubo, "projection", 16))).toEqual(Rounded(left.getProjectionMatrix().asArray()));
            expect(Rounded(UboValue(ubo, "projectionR", 16))).toEqual(Rounded(right.getProjectionMatrix().asArray()));
            expect(Rounded(UboValue(ubo, "inverseProjection", 16))).toEqual(Rounded(Matrix.Invert(left.getProjectionMatrix()).asArray()));
            expect(Rounded(UboValue(ubo, "inverseProjectionR", 16))).toEqual(Rounded(Matrix.Invert(right.getProjectionMatrix()).asArray()));
            // each eye's own position, not the head's
            expect(Rounded(UboValue(ubo, "vEyePosition", 3))).toEqual(Rounded(left.globalPosition.asArray()));
            expect(Rounded(UboValue(ubo, "vEyePositionR", 3))).toEqual(Rounded(right.globalPosition.asArray()));
            expect(left.globalPosition.equals(parent.globalPosition)).toBe(false);
        });

        it("writes a forced view position (a mirror's) for both eyes", () => {
            CreateRig(scene, true);
            scene._createMultiviewUbo();
            scene.updateTransformMatrix();
            scene._forcedViewPosition = new Vector3(1, 2, 3);
            const ubo = scene.finalizeSceneUbo();
            scene._forcedViewPosition = null;

            expect(UboValue(ubo, "vEyePosition", 3)).toEqual([1, 2, 3]);
            expect(UboValue(ubo, "vEyePositionR", 3)).toEqual([1, 2, 3]);
        });

        it("writes the position of the camera for a single view", () => {
            const { left } = CreateRig(scene, false);
            scene.activeCamera = left;
            scene.updateTransformMatrix();
            const ubo = scene.finalizeSceneUbo();

            expect(ubo).toBe(scene._singleViewSceneUbo);
            expect(Rounded(UboValue(ubo, "vEyePosition", 3))).toEqual(Rounded(left.globalPosition.asArray()));
            expect(ubo.getUniformNames()).not.toContain("vEyePositionR");
        });

        it("keeps the view-projection of each eye in the previous frame for WGSL shaders", () => {
            Object.defineProperty(engine, "isWebGPU", { value: true });
            const { left, right } = CreateRig(scene, true);
            scene._createMultiviewUbo();
            const transform = (eye: TargetCamera) => eye.getViewMatrix(true).multiply(eye.getProjectionMatrix()).asArray();

            scene.updateTransformMatrix();
            scene.finalizeSceneUbo();
            const [previousLeft, previousRight] = [transform(left), transform(right)];
            engine.endFrame();
            engine.beginFrame();
            left.position.x -= 0.01;
            right.position.x += 0.02;
            [left, right].forEach((eye) => eye.getViewMatrix(true));
            scene.updateTransformMatrix();
            const ubo = scene.finalizeSceneUbo();

            expect(Rounded(UboValue(ubo, "previousViewProjection", 16))).toEqual(Rounded(previousLeft));
            expect(Rounded(UboValue(ubo, "previousViewProjectionR", 16))).toEqual(Rounded(previousRight));
            expect(Rounded(UboValue(ubo, "viewProjectionR", 16))).toEqual(Rounded(transform(right)));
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

        // Points of each eye's frustum, as a receiver selects its cascade: with the view depth of the eye it renders for, or with
        // multiview with the left eye's for both eyes (the view matrix of the multiview scene UBO). `reach` is the part of each eye's
        // clip range sampled. Returns the number of points checked.
        function CheckReceivers(rig: IRig, multiview: boolean, shadows: CascadedShadowGenerator, cascades: Matrix[], reach: number): number {
            const breaks: number[] = (shadows as any)._viewSpaceFrustumsZ;
            const lengths: number[] = (shadows as any)._frustumLengths;
            const depthOf = (point: Vector3, camera: Camera) => Vector3.TransformCoordinates(point, camera.getViewMatrix()).z;

            let checked = 0;
            for (const eye of [rig.left, rig.right]) {
                const selecting = multiview ? rig.left : eye;
                const inverse = Matrix.Invert(eye.getTransformationMatrix());
                for (const x of [-1, -0.5, 0, 0.5, 1]) {
                    for (const y of [-1, 0, 1]) {
                        const nearPoint = Vector3.TransformCoordinates(new Vector3(x, y, -1), inverse);
                        const farPoint = Vector3.TransformCoordinates(new Vector3(x, y, 1), inverse);
                        for (let step = 0; step <= 1000; step++) {
                            const point = Vector3.Lerp(nearPoint, farPoint, (step / 1000) * reach);
                            const depth = depthOf(point, selecting);
                            const cascade = breaks.findIndex((end, index) => depth >= end - lengths[index] && depth <= end);
                            if (cascade < 0) {
                                continue;
                            }
                            const position = Vector3.TransformCoordinates(point, cascades[cascade]);
                            expect(Math.abs(position.x), `${eye.name} cascade ${cascade}`).toBeLessThanOrEqual(1 + Texel);
                            expect(Math.abs(position.y), `${eye.name} cascade ${cascade}`).toBeLessThanOrEqual(1 + Texel);
                            checked++;
                        }
                    }
                }
            }
            return checked;
        }

        it.each([
            ["multiview", true],
            ["per eye", false],
        ])("holds what each receiver selects, whatever the clip range and direction of each eye (%s)", (_name, multiview) => {
            const rig = CreateRig(scene, multiview, [
                { near: 0.1, far: 100, yaw: -0.15 },
                { near: 0.3, far: 60, yaw: 0.2 },
            ]);
            const shadows = CreateShadows();
            const cascades = ComputeCascades(shadows, multiview ? rig.parent : rig.left);

            expect(CheckReceivers(rig, multiview, shadows, cascades, 0.25)).toBeGreaterThan(1000);
        });

        // The eyes compute their projections from their field of view and clip range, and are sampled up to their far planes: the
        // right eye's frustum must reach as far as the left eye's view depth selects the last cascade, not just its own view depth
        it.each([
            ["multiview", true],
            ["per eye", false],
        ])("holds what each receiver selects with projections the eyes compute (%s)", (_name, multiview) => {
            const rig = CreateRig(scene, multiview, [
                { near: 0.1, far: 100, yaw: -0.15 },
                { near: 0.3, far: 60, yaw: 0.2 },
            ]);
            for (const camera of [rig.parent, rig.left, rig.right]) {
                camera.unfreezeProjectionMatrix();
                camera.fov = Math.PI / 2;
                camera.getProjectionMatrix(true);
            }
            const shadows = CreateShadows();
            const cascades = ComputeCascades(shadows, multiview ? rig.parent : rig.left);

            expect(CheckReceivers(rig, multiview, shadows, cascades, 1)).toBeGreaterThan(1000);
        });

        // The right eye's far plane crosses the end of the last cascade as the left eye's view depth selects it: some of its edges reach
        // that depth before the far plane, the others end at the far plane. Its part of the slice is bounded by both, and reaches the
        // points where they cross on its far plane.
        it("holds what each receiver selects when an eye's far plane crosses the end of the last cascade (multiview)", () => {
            const rig = CreateRig(scene, true, [
                { near: 0.1, far: 100, yaw: -0.15 },
                { near: 0.3, far: 25, yaw: 0.35 },
            ]);
            const shadows = CreateShadows();
            const cascades = ComputeCascades(shadows, rig.parent);

            // the left eye's view depths of the right eye's far corners are on both sides of the end of the last cascade
            const lastBreak: number = (shadows as any)._viewSpaceFrustumsZ[3];
            const inverse = Matrix.Invert(rig.right.getTransformationMatrix());
            const farDepths = [-1, 1].map((x) => Vector3.TransformCoordinates(Vector3.TransformCoordinates(new Vector3(x, 0, 1), inverse), rig.left.getViewMatrix()).z);
            expect(Math.min(...farDepths)).toBeLessThan(lastBreak);
            expect(Math.max(...farDepths)).toBeGreaterThan(lastBreak);

            expect(CheckReceivers(rig, true, shadows, cascades, 1)).toBeGreaterThan(1000);
        });

        function ExpectFinite(cascades: Matrix[]): void {
            cascades.forEach((cascade, index) =>
                expect(
                    cascade.m.every((value) => Number.isFinite(value)),
                    `cascade ${index}`
                ).toBe(true)
            );
        }

        // The breaks come from a clip range of 100, but the eyes render with projections that end at 5: the last cascade holds no part
        // of either eye's view
        it.each([
            ["multiview", true],
            ["per eye", false],
        ])("keeps the cascades finite beyond the far planes of the eyes (%s)", (_name, multiview) => {
            const rig = CreateRig(scene, multiview, [
                { near: 0.1, far: 5, yaw: -0.15 },
                { near: 0.1, far: 5, yaw: 0.2 },
            ]);
            for (const camera of [rig.parent, rig.left, rig.right]) {
                camera.maxZ = 100;
            }
            const shadows = CreateShadows();
            const cascades = ComputeCascades(shadows, multiview ? rig.parent : rig.left);

            ExpectFinite(cascades);
            expect(CheckReceivers(rig, multiview, shadows, cascades, 1)).toBeGreaterThan(1000);
        });

        // The cascades have no depth: they all end at the near plane of each eye, which is what the receivers there select. Each eye's
        // near plane can round to just beyond that depth, and then holds no part of the slices.
        it("keeps the cascades finite when they have no depth (per eye)", () => {
            const rig = CreateRig(scene, false, [
                { near: 0.1, far: 5, yaw: -0.15 },
                { near: 0.1, far: 5, yaw: 0.2 },
            ]);
            const shadows = CreateShadows();
            shadows.setMinMaxDistance(0, 0);
            const cascades = ComputeCascades(shadows, rig.left);

            ExpectFinite(cascades);
            for (const eye of [rig.left, rig.right]) {
                for (const corner of FrustumCorners(eye, eye.minZ)) {
                    for (const cascade of cascades) {
                        const position = Vector3.TransformCoordinates(corner, cascade);
                        expect(Math.abs(position.x)).toBeLessThanOrEqual(1 + Texel);
                        expect(Math.abs(position.y)).toBeLessThanOrEqual(1 + Texel);
                    }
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
        beforeEach(() => {
            // NullEngine has no GL context to generate the mipmaps of the layers with
            vi.spyOn(engine, "generateMipmaps").mockImplementation(() => {});
        });

        // a capture sampled per eye, as transmission owns it
        function CreateTarget(options?: { eyeLayers?: boolean; type?: number }): RenderTargetTexture {
            const target = new RenderTargetTexture("background", 64, scene, { generateMipMaps: true, type: options?.type });
            target.renderList = [CreateBox("wall", { size: 1 }, scene)];
            target._renderEyeLayersInMultiview = options?.eyeLayers ?? true;
            return target;
        }

        function RenderAndRecordPasses(target: RenderTargetTexture, useCameraPostProcess = false): Array<{ camera: Camera | null; multiviewUbo: boolean }> {
            const passes: Array<{ camera: Camera | null; multiviewUbo: boolean }> = [];
            const observer = target.onBeforeRenderObservable.add(() => {
                passes.push({ camera: scene.activeCamera, multiviewUbo: scene.getSceneUniformBuffer().getUniformNames().includes("viewProjectionR") });
            });
            target.render(useCameraPostProcess);
            target.onBeforeRenderObservable.remove(observer);
            return passes;
        }

        function CreateGlass(kind: string, target: RenderTargetTexture): Material {
            if (kind === "OpenPBRMaterial") {
                const material = new OpenPBRMaterial("glass", scene);
                material.transmissionWeight = 1;
                material.backgroundRefractionTexture = target;
                return material;
            }
            const material = new PBRMaterial("glass", scene);
            material.subSurface.isRefractionEnabled = true;
            material.subSurface.refractionTexture = target;
            return material;
        }

        const Glasses = [
            ["OpenPBRMaterial", "REFRACTED_BACKGROUND_EYE_LAYERS", "backgroundRefractionSampler"],
            ["PBRMaterial", "SS_REFRACTIONMAP_EYE_LAYERS", "refractionSampler"],
        ];

        it("renders the view of each eye, in a layer, when its owner asks for them in multiview", () => {
            const rig = CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();

            expect(GetMultiviewEyeLayers(target, true)).toBeNull();
            const passes = RenderAndRecordPasses(target);

            expect(passes).toEqual([
                { camera: rig.left, multiviewUbo: false },
                { camera: rig.right, multiviewUbo: false },
            ]);
            expect(GetMultiviewEyeLayers(target, true)).toBe(target._eyeLayersTexture);
            expect(target._eyeLayersTexture!.getInternalTexture()!.width).toBe(64);
            expect((target as any)._eyeLayers.renderTarget.layers).toBe(2);
            expect(scene.activeCamera).toBe(rig.parent);
        });

        it.each(Glasses)("renders the view of each eye on WebGPU too, which the WGSL %s declares as a texture array when it samples it", async (kind, define, sampler) => {
            Object.defineProperty(engine, "isWebGPU", { value: true });
            const rig = CreateRig(scene, true);
            const target = CreateTarget();
            const material = CreateGlass(kind, target);
            const mesh = CreateMesh(scene, material);
            const subMesh = mesh.subMeshes[0];
            scene.updateTransformMatrix();
            const bound = new Map<Effect, unknown[]>();
            const bind = async (effect: Effect) => {
                // the effect loads its shaders before it can be bound
                await vi.waitFor(() => expect(effect.getPipelineContext()).not.toBeNull());
                bound.set(effect, []);
                vi.spyOn(effect, "setTexture").mockImplementation((name, texture) => {
                    if (name === sampler) {
                        bound.get(effect)!.push(texture);
                    }
                });
                material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);
                return bound.get(effect);
            };

            // before the layers: a 2D texture
            expect(CompiledDefines(mesh)).not.toContain(`#define ${define}`);
            const previousEffect = subMesh.effect!;
            expect(previousEffect.shaderLanguage).toBe(ShaderLanguage.WGSL);
            expect(TextureViewDimension(ProcessEffectWGSL(previousEffect, engine), sampler)).toBe("2d");

            expect(RenderAndRecordPasses(target)).toEqual([
                { camera: rig.left, multiviewUbo: false },
                { camera: rig.right, multiviewUbo: false },
            ]);
            expect((target as any)._eyeLayers.renderTarget.layers).toBe(2);

            // the defines select the variant with layers; the previous variant still draws (hot swapping keeps it until the next is
            // ready): it gets the 2D texture it declares
            (subMesh.materialDefines as any)[define] = true;
            expect(await bind(previousEffect)).toEqual([target]);

            // the variant with layers declares a texture array, and gets the layers
            (subMesh.materialDefines as any)[define] = false;
            expect(CompiledDefines(mesh)).toContain(`#define ${define}`);
            const effect = subMesh.effect!;
            expect(effect).not.toBe(previousEffect);
            expect(TextureViewDimension(ProcessEffectWGSL(effect, engine), sampler)).toBe("2d-array");
            expect(await bind(effect)).toEqual([target._eyeLayersTexture]);
        });

        // A mirror on the floor, facing up, reflecting a wall
        function CreateMirror(): MirrorTexture {
            const mirror = new MirrorTexture("mirror", 64, scene);
            mirror.mirrorPlane = new Plane(0, -1, 0, 0);
            mirror.renderList = [CreateBox("wall", { size: 1 }, scene)];
            return mirror;
        }

        const Mirrors = [
            ["StandardMaterial", (s: Scene) => new StandardMaterial("floor", s)],
            ["PBRMaterial", (s: Scene) => new PBRMaterial("floor", s)],
            ["BackgroundMaterial", (s: Scene) => new BackgroundMaterial("floor", s)],
        ] as const;

        it.each(Mirrors)("reflects each eye's view of a mirror in multiview for %s, each eye mirrored from its own position", (_name, create) => {
            const rig = CreateRig(scene, true);
            const mirror = CreateMirror();
            const material = create(scene) as StandardMaterial;
            material.reflectionTexture = mirror;
            const mesh = CreateMesh(scene, material);
            scene.updateTransformMatrix();
            const eyes: Array<{ camera: Camera | null; mirroredEye: number[] }> = [];
            mirror.onBeforeRenderObservable.add(() => {
                eyes.push({ camera: scene.activeCamera, mirroredEye: scene._forcedViewPosition!.asArray().map((v) => +v.toFixed(4)) });
            });

            mirror.render();

            // each eye, mirrored by the floor (y = 0)
            const mirrored = (eye: TargetCamera) => [eye.globalPosition.x, -eye.globalPosition.y, eye.globalPosition.z].map((v) => +v.toFixed(4) + 0);
            expect(eyes.map((pass) => pass.camera)).toEqual([rig.left, rig.right]);
            expect(eyes.map((pass) => pass.mirroredEye.map((v) => v + 0))).toEqual([mirrored(rig.left), mirrored(rig.right)]);
            expect(GetMultiviewEyeLayers(mirror, true)).toBe(mirror._eyeLayersTexture);
            expect(CompiledDefines(mesh)).toContain("#define REFLECTIONMAP_EYE_LAYERS");
        });

        it("reflects the view of the left eye in a mirror that a material without eye layers also reflects", () => {
            const rig = CreateRig(scene, true);
            const mirror = CreateMirror();
            const floor = new StandardMaterial("floor", scene);
            floor.reflectionTexture = mirror;
            const mesh = CreateMesh(scene, floor);
            // a material that samples the mirror itself (a node or shader material)
            const custom = new ShaderMaterial("custom", scene, { vertexSource: "", fragmentSource: "" }, { samplers: ["mirrorSampler"] });
            custom.setTexture("mirrorSampler", mirror);
            scene.updateTransformMatrix();

            expect(RenderAndRecordPasses(mirror)).toEqual([{ camera: rig.left, multiviewUbo: false }]);
            expect(mirror._eyeLayersTexture).toBeNull();
            expect(CompiledDefines(mesh)).not.toContain("#define REFLECTIONMAP_EYE_LAYERS");

            // once nothing else samples the mirror itself
            custom.dispose();
            expect(RenderAndRecordPasses(mirror).map((pass) => pass.camera)).toEqual([rig.left, rig.right]);
            expect(CompiledDefines(mesh)).toContain("#define REFLECTIONMAP_EYE_LAYERS");
        });

        // Every texture slot of a material class (its texture properties), and the slots of its plugins: the mirror renders its eye layers only
        // when each use of it samples them, which only the reflection in projection mode (and the 2D refraction of StandardMaterial) does
        function TextureSlots(material: Material): string[] {
            const slots = new Set<string>();
            for (let proto = Object.getPrototypeOf(material); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
                for (const name of Object.getOwnPropertyNames(proto)) {
                    const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
                    // the texture properties with no texture yet (not the booleans about textures, not the default BRDF of PBR), not the
                    // shortcuts to the image processing configuration of the scene (cameraColorGradingTexture), not the targets the
                    // subsurface scattering of OpenPBR is given (its irradiance and its depth)
                    if (name.endsWith("Texture") && !name.startsWith("camera") && !name.startsWith("sss") && descriptor.set && (material as any)[name] == null) {
                        slots.add(name);
                    }
                }
            }
            return [...slots].sort();
        }

        const PluginSlots: Record<string, string[]> = {
            StandardMaterial: ["detailMap.texture"],
            PBRMaterial: [
                "detailMap.texture",
                "clearCoat.texture",
                "clearCoat.bumpTexture",
                "sheen.texture",
                "subSurface.thicknessTexture",
                "iridescence.texture",
                "anisotropy.texture",
            ],
            BackgroundMaterial: [],
            OpenPBRMaterial: [],
        };
        const EyeLayerSlots: Record<string, string[]> = {
            StandardMaterial: ["reflectionTexture", "refractionTexture"],
            PBRMaterial: ["reflectionTexture"],
            BackgroundMaterial: ["reflectionTexture"],
            OpenPBRMaterial: [],
        };
        const MaterialClasses = [
            ["StandardMaterial", (s: Scene) => new StandardMaterial("material", s)],
            ["PBRMaterial", (s: Scene) => new PBRMaterial("material", s)],
            ["BackgroundMaterial", (s: Scene) => new BackgroundMaterial("material", s)],
            ["OpenPBRMaterial", (s: Scene) => new OpenPBRMaterial("material", s)],
        ] as const;

        function SetSlot(material: Material, slot: string, texture: unknown) {
            const path = slot.split(".");
            const owner = path.slice(0, -1).reduce((object: any, name) => object[name], material);
            // a plugin samples its textures once enabled
            for (const flag of ["isEnabled", "isTranslucencyEnabled"]) {
                if (flag in owner) {
                    owner[flag] = true;
                }
            }
            owner[path[path.length - 1]] = texture;
        }

        it.each(MaterialClasses)("samples the eye layers of a mirror through every use of %s that samples them, and only those", (name, create) => {
            CreateRig(scene, true);
            const mirror = CreateMirror();
            const slots = [...TextureSlots(create(scene)), ...PluginSlots[name]];
            expect(slots).toEqual(expect.arrayContaining(EyeLayerSlots[name]));
            expect(slots.length).toBeGreaterThan(EyeLayerSlots[name].length);

            const sampled: string[] = [];
            for (const slot of slots) {
                const material = create(scene);
                expect(material._samplesEyeLayersOf(mirror)).toBe(true);
                SetSlot(material, slot, mirror);
                expect([slot, material.hasTexture(mirror)]).toEqual([slot, true]);
                if (material._samplesEyeLayersOf(mirror)) {
                    sampled.push(slot);
                }
                material.dispose();
            }
            expect(sampled).toEqual(EyeLayerSlots[name]);
        });

        it.each(MaterialClasses.filter(([name]) => EyeLayerSlots[name].length))(
            "samples a mirror in 2D through an eye layer slot of %s in another configuration, or when another slot samples it too",
            (name, create) => {
                CreateRig(scene, true);
                const mirror = CreateMirror();
                const slot = EyeLayerSlots[name][0];
                const otherSlot = TextureSlots(create(scene)).find((candidate) => EyeLayerSlots[name].indexOf(candidate) === -1)!;
                const material = create(scene);
                SetSlot(material, slot, mirror);
                expect(material._samplesEyeLayersOf(mirror)).toBe(true);

                // the same slot, in a mode that samples the texture itself
                mirror.coordinatesMode = Constants.TEXTURE_EXPLICIT_MODE;
                expect(material._samplesEyeLayersOf(mirror)).toBe(slot === "refractionTexture");
                mirror.coordinatesMode = Constants.TEXTURE_PROJECTION_MODE;

                // another slot of the same material
                SetSlot(material, otherSlot, mirror);
                expect(material._samplesEyeLayersOf(mirror)).toBe(false);
                SetSlot(material, otherSlot, null);
                expect(material._samplesEyeLayersOf(mirror)).toBe(true);

                // the WGSL shaders have no eye layers
                (material as any)._shaderLanguage = ShaderLanguage.WGSL;
                expect(material._samplesEyeLayersOf(mirror)).toBe(false);
            }
        );

        // The mirror is also the environment texture of the scene, which a material without a texture of its own samples (in 2D)
        const EnvironmentUses = [
            ["StandardMaterial, which never samples it", (s: Scene) => new StandardMaterial("material", s), true],
            ["BackgroundMaterial, which never samples it", (s: Scene) => new BackgroundMaterial("material", s), true],
            ["OpenPBRMaterial without radiance texture", (s: Scene) => new OpenPBRMaterial("material", s), false],
            [
                "OpenPBRMaterial with a radiance texture of its own",
                (s: Scene) => {
                    const material = new OpenPBRMaterial("material", s);
                    material._radianceTexture = new RenderTargetTexture("radiance", 16, s);
                    return material;
                },
                true,
            ],
            ["PBRMaterial reflecting it (in projection mode, with eye layers)", (s: Scene) => new PBRMaterial("material", s), true],
            [
                "PBRMaterial refracting it through the sub-surface",
                (s: Scene) => {
                    const material = new PBRMaterial("material", s);
                    material.reflectionTexture = new RenderTargetTexture("reflection", 16, s);
                    material.subSurface.isRefractionEnabled = true;
                    return material;
                },
                false,
            ],
            [
                "PBRMaterial with a reflection texture of its own",
                (s: Scene) => {
                    const material = new PBRMaterial("material", s);
                    material.reflectionTexture = new RenderTargetTexture("reflection", 16, s);
                    return material;
                },
                true,
            ],
            ["a material class that does not tell (a shader material)", (s: Scene) => new ShaderMaterial("material", s, { vertexSource: "", fragmentSource: "" }), false],
        ] as const;

        it.each(EnvironmentUses)("samples the eye layers of a mirror that is the environment texture of the scene too, for %s", (_name, create, sampled) => {
            const rig = CreateRig(scene, true);
            const mirror = CreateMirror();
            const floor = new StandardMaterial("floor", scene);
            floor.reflectionTexture = mirror;
            const mesh = CreateMesh(scene, floor);
            const material = create(scene);
            expect(material.hasTexture(mirror)).toBe(false);
            expect(material._samplesEyeLayersOf(mirror)).toBe(true);
            scene.environmentTexture = mirror;
            scene.updateTransformMatrix();

            expect(material._samplesEyeLayersOf(mirror)).toBe(sampled);
            // the mirror renders the view of each eye only when every material samples them
            const passes = RenderAndRecordPasses(mirror).map((pass) => pass.camera);
            expect(passes).toEqual(sampled ? [rig.left, rig.right] : [rig.left]);
            expect(CompiledDefines(mesh).indexOf("#define REFLECTIONMAP_EYE_LAYERS") !== -1).toBe(sampled);

            // and both again once it is not the environment texture anymore
            scene.environmentTexture = null;
            expect(material._samplesEyeLayersOf(mirror)).toBe(true);
            expect(RenderAndRecordPasses(mirror).map((pass) => pass.camera)).toEqual([rig.left, rig.right]);
        });

        it("reflects the view of the left eye in a mirror that another material of the same class samples in 2D", () => {
            const rig = CreateRig(scene, true);
            const mirror = CreateMirror();
            const floor = new StandardMaterial("floor", scene);
            floor.reflectionTexture = mirror;
            const mesh = CreateMesh(scene, floor);
            // the same class, sampling the mirror as its emissive texture
            const screen = new StandardMaterial("screen", scene);
            screen.emissiveTexture = mirror;
            CreateMesh(scene, screen);
            scene.updateTransformMatrix();

            expect(RenderAndRecordPasses(mirror)).toEqual([{ camera: rig.left, multiviewUbo: false }]);
            expect(mirror._eyeLayersTexture).toBeNull();
            expect(CompiledDefines(mesh)).not.toContain("#define REFLECTIONMAP_EYE_LAYERS");

            // the mirror renders each eye's view once nothing samples it in 2D
            screen.emissiveTexture = null;
            expect(RenderAndRecordPasses(mirror).map((pass) => pass.camera)).toEqual([rig.left, rig.right]);
            expect(CompiledDefines(mesh)).toContain("#define REFLECTIONMAP_EYE_LAYERS");

            // and the view of the left eye again once a reflection samples it in another mode
            floor.reflectionTexture = null;
            const explicit = new StandardMaterial("explicit", scene);
            explicit.reflectionTexture = mirror;
            mirror.coordinatesMode = Constants.TEXTURE_EXPLICIT_MODE;
            expect(RenderAndRecordPasses(mirror)).toEqual([{ camera: rig.left, multiviewUbo: false }]);
            expect(mirror._eyeLayersTexture).toBeNull();
        });

        it("refracts each eye's view of a capture its owner renders per eye, for StandardMaterial", () => {
            CreateRig(scene, true);
            const capture = CreateTarget({ eyeLayers: false });
            capture.renderEyeLayersInMultiview = true;
            const glass = new StandardMaterial("glass", scene);
            glass.refractionTexture = capture;
            const mesh = CreateMesh(scene, glass);
            scene.updateTransformMatrix();

            capture.render();

            expect(CompiledDefines(mesh)).toContain("#define REFRACTIONMAP_EYE_LAYERS");
        });

        it("reflects a mirror as before when the camera renders one eye at a time", () => {
            const rig = CreateRig(scene, false);
            const mirror = CreateMirror();
            const floor = new StandardMaterial("floor", scene);
            floor.reflectionTexture = mirror;
            const mesh = CreateMesh(scene, floor);
            scene.activeCamera = rig.left;
            scene.updateTransformMatrix();

            expect(RenderAndRecordPasses(mirror).map((pass) => pass.camera)).toEqual([rig.left]);
            expect(CompiledDefines(mesh)).not.toContain("#define REFLECTIONMAP_EYE_LAYERS");
        });

        it.each(Glasses)("renders itself with the view of the left eye in multiview otherwise, even when %s samples it", (kind, define) => {
            const rig = CreateRig(scene, true);
            const target = CreateTarget({ eyeLayers: false });
            const mesh = CreateMesh(scene, CreateGlass(kind, target));
            scene.updateTransformMatrix();
            CompiledDefines(mesh);

            expect(RenderAndRecordPasses(target)).toEqual([{ camera: rig.left, multiviewUbo: false }]);
            expect(target._eyeLayersTexture).toBeNull();
            expect(CompiledDefines(mesh)).not.toContain(`#define ${define}`);
        });

        it("renders every layer of a texture array (a cascaded shadow map) with the view of the left eye in multiview", () => {
            const rig = CreateRig(scene, true);
            const target = new RenderTargetTexture("cascades", { width: 64, height: 64, layers: 3 }, scene);
            target.renderList = [CreateBox("caster", { size: 1 }, scene)];
            // as a WebGL engine creates it (NullEngine does not flag texture arrays)
            target.getInternalTexture()!.is2DArray = true;
            target._renderEyeLayersInMultiview = true;
            scene.updateTransformMatrix();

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

            expect(RenderAndRecordPasses(target)).toEqual([{ camera: rig.right, multiviewUbo: false }]);
            expect(target._eyeLayersTexture).toBeNull();
        });

        it("renders the view of each eye in turn, for a material that samples the texture itself, when the camera renders one eye at a time", () => {
            const rig = CreateRig(scene, false);
            const target = CreateTarget();
            const glass = CreateGlass("PBRMaterial", target);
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
            // the refraction is shaded: the stereo defines are absent from a compiled effect, not from a missing one
            expect(mesh.subMeshes[0].effect?.isReady()).toBe(true);
            expect(defines).toContain("#define SS_REFRACTION");
            expect(defines).not.toContain("#define MULTIVIEW");
            expect(defines).not.toContain("#define SS_REFRACTIONMAP_EYE_LAYERS");
        });

        it("keeps the scene UBO of single views across its passes in multiview", () => {
            CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();
            const singleViewUbo = scene._singleViewSceneUbo;

            target.render();

            expect(scene._singleViewSceneUbo).toBe(singleViewUbo);
            expect(scene._singleViewSceneUbo).not.toBe(scene._multiviewSceneUbo);
        });

        it.each(Glasses)("makes %s sample the view of each eye from the layers in multiview", (kind, define) => {
            CreateRig(scene, true);
            const target = CreateTarget();
            const mesh = CreateMesh(scene, CreateGlass(kind, target));
            scene.updateTransformMatrix();

            // the layers are there once the target renders
            expect(CompiledDefines(mesh)).not.toContain(`#define ${define}`);
            target.render();

            const defines = CompiledDefines(mesh);
            expect(defines).toContain("#define MULTIVIEW");
            expect(defines).toContain(`#define ${define}`);
        });

        it.each(Glasses)("makes a frozen %s sample the layers once they are rendered, and stop when they go", (kind, define) => {
            CreateRig(scene, true);
            const target = CreateTarget();
            const material = CreateGlass(kind, target);
            const mesh = CreateMesh(scene, material);
            scene.updateTransformMatrix();
            CompiledDefines(mesh);
            material.freeze();

            target.render();
            expect(CompiledDefines(mesh)).toContain(`#define ${define}`);

            // a post process of the texture renders to the texture itself
            target.addPostProcess(new PassPostProcess("pass", 1, null, undefined, engine));
            target.render();
            expect(target._eyeLayersTexture).toBeNull();
            expect(CompiledDefines(mesh)).not.toContain(`#define ${define}`);
        });

        it("renders the layers the first time it renders in multiview, before any material samples it", () => {
            CreateRig(scene, true);
            const target = CreateTarget();
            target.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            scene.customRenderTargets.push(target);
            scene.render();
            scene.render();

            expect(target._eyeLayersTexture).not.toBeNull();
            const mesh = CreateMesh(scene, CreateGlass("PBRMaterial", target));
            expect(CompiledDefines(mesh)).toContain("#define SS_REFRACTIONMAP_EYE_LAYERS");
        });

        it.each(Glasses)("binds to %s the sampler of the effect that draws, while the next variant compiles", (kind, define, sampler) => {
            CreateRig(scene, true);
            const target = CreateTarget();
            const material = CreateGlass(kind, target);
            const mesh = CreateMesh(scene, material);
            scene.updateTransformMatrix();
            const subMesh = mesh.subMeshes[0];
            CompiledDefines(mesh);
            const previousEffect = subMesh.effect!;
            target.render();
            // the defines select the variant with layers; the previous variant still draws (hot swapping keeps it until the next is ready)
            (subMesh.materialDefines as any)[define] = true;
            const bound: unknown[] = [];
            vi.spyOn(previousEffect, "setTexture").mockImplementation((name, texture) => {
                if (name === sampler) {
                    bound.push(texture);
                }
            });

            material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);

            expect(bound).toEqual([target]);
        });

        it.each([
            ["a half float", Constants.TEXTURETYPE_HALF_FLOAT, false],
            ["an 8-bit", Constants.TEXTURETYPE_UNSIGNED_BYTE, false],
            ["a full float", Constants.TEXTURETYPE_FLOAT, true],
        ])("samples the layers of %s capture in high precision only if it needs it", (_name, type, highp) => {
            CreateRig(scene, true);
            const target = CreateTarget({ type });
            const meshes = [CreateMesh(scene, CreateGlass("OpenPBRMaterial", target)), CreateMesh(scene, CreateGlass("PBRMaterial", target))];
            scene.updateTransformMatrix();
            target.render();

            expect(CompiledDefines(meshes[0]).includes("#define REFRACTED_BACKGROUND_EYE_LAYERS_HIGHP")).toBe(highp);
            expect(CompiledDefines(meshes[1]).includes("#define SS_REFRACTIONMAP_EYE_LAYERS_HIGHP")).toBe(highp);
        });

        it("falls back to the view of the left eye when the camera's post processes render it", () => {
            const rig = CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();
            target.render();

            expect(RenderAndRecordPasses(target, true)).toEqual([{ camera: rig.left, multiviewUbo: false }]);
            expect(target._eyeLayersTexture).toBeNull();
        });

        it("renders the layers into a texture array of its own, with the samples of the texture", () => {
            CreateRig(scene, true);
            const colorAttachment = new InternalTexture(engine, InternalTextureSource.RenderTarget);
            const target = new RenderTargetTexture("background", 64, scene, { colorAttachment });
            target.renderList = [CreateBox("wall", { size: 1 }, scene)];
            target._renderEyeLayersInMultiview = true;
            // as transmission sets them after creating the texture
            const samples = vi.spyOn(target, "samples", "get").mockReturnValue(4);
            const create = vi.spyOn(engine, "createRenderTargetTexture");
            scene.updateTransformMatrix();

            target.render();
            const eyeLayers = (target as any)._eyeLayers.renderTarget;
            expect(create).toHaveBeenCalledTimes(1);
            expect(create.mock.calls[0][0]).toEqual({ width: 64, height: 64, layers: 2 });
            expect(create.mock.calls[0][1]).not.toHaveProperty("colorAttachment");
            expect(create.mock.calls[0][1]).toMatchObject({ samples: 4 });
            expect(target._eyeLayersTexture!.getInternalTexture()).not.toBe(colorAttachment);

            const setSamples = vi.spyOn(eyeLayers, "setSamples");
            samples.mockReturnValue(2);
            target.render();
            expect(setSamples).toHaveBeenCalledWith(2);
        });

        it("generates the mipmaps of the layers once, after the last eye", () => {
            CreateRig(scene, true);
            const target = CreateTarget();
            scene.updateTransformMatrix();
            target.render();
            const unbinds = vi.spyOn(engine, "unBindFramebuffer");
            const mipmaps = vi.mocked(engine.generateMipmaps);
            mipmaps.mockClear();

            target.render();

            expect(unbinds.mock.calls.map((call) => call[1])).toEqual([true, true]);
            expect(mipmaps.mock.calls).toEqual([[target._eyeLayersTexture!.getInternalTexture()]]);
        });
    });
});
