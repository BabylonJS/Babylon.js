import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { ShaderStore } from "core/Engines/shaderStore";
import { ClusteredLightContainer } from "core/Lights/Clustered/clusteredLightContainer";
import { PointLight } from "core/Lights/pointLight";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type Material } from "core/Materials/material";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";

import "core/Engines/Extensions/engine.multiview";
import "core/Lights/Clustered/clusteredLightingSceneComponent";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/pbr.vertex";
import "core/Shaders/lightProxy.fragment";
import "core/Shaders/lightProxy.vertex";

// Clustered lights with a stereo rig built the way WebXRCamera builds it: rig cameras with frozen, asymmetric projections, here canted
// (each eye turned outwards, as the displays of some headsets) so that the eyes see the lights at clearly different depths and places.
// Each eye must find the lights that light its fragments as it does when it renders alone: with both eyes in one draw (multiview), each
// eye has its tile mask and the depth slices of a light cover its depths in both eyes; with the eyes rendered one after the other in
// side-by-side viewports, the tiles of an eye cover its viewport.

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

interface IRig {
    parent: FreeCamera;
    eyes: TargetCamera[];
}

function CreateRig(scene: Scene, multiview: boolean): IRig {
    const head = new Vector3(0, 1.6, 0);
    const tan = (degrees: number) => Math.tan((degrees * Math.PI) / 180);
    const projections = [OffCenterProjection(tan(50), tan(40), tan(45), tan(50), 0.1, 100), OffCenterProjection(tan(40), tan(50), tan(45), tan(50), 0.1, 100)];

    const parent = new FreeCamera("xr", head.clone(), scene);
    parent.minZ = 0.1;
    parent.maxZ = 100;
    parent.freezeProjectionMatrix(projections[0].clone());
    parent.cameraRigMode = Camera.RIG_MODE_CUSTOM;
    const eyes = [-1, 1].map((side, index) => {
        const eye = new TargetCamera(`eye${index}`, head.add(new Vector3(side * 0.032, 0, 0)), scene);
        eye.minZ = 0.1;
        eye.maxZ = 100;
        // canted eyes
        eye.rotation.y = side * 0.35;
        eye.isRigCamera = true;
        eye.rigParent = parent;
        eye.freezeProjectionMatrix(projections[index]);
        return eye;
    });
    parent._rigCameras = eyes;
    if (multiview) {
        parent.outputRenderTarget = new MultiviewRenderTarget(scene, { width: 128, height: 128 });
        parent._renderingMultiview = true;
    } else {
        // side by side in the canvas
        eyes[0].viewport = new Viewport(0, 0, 0.5, 1);
        eyes[1].viewport = new Viewport(0.5, 0, 0.5, 1);
    }
    scene.activeCamera = parent;
    return { parent, eyes };
}

describe("Clustered lights with stereo cameras", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
        vi.spyOn(engine, "version", "get").mockReturnValue(2);
        // NullEngine doesn't support clustered lighting, so bypass the check
        vi.spyOn(ClusteredLightContainer, "IsLightSupported").mockReturnValue(true);
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // Lights in front of the head, near and far, left and right: in the views of canted eyes, their depths differ by up to tens of centimeters
    function CreateLights(container: ClusteredLightContainer): PointLight[] {
        const lights: PointLight[] = [];
        for (const [x, z, range] of [
            [-1.5, 1, 0.3],
            [1.5, 1, 0.3],
            [-3, 4, 0.5],
            [3, 4, 0.5],
            [0, 2, 0.2],
            [-0.6, 8, 1],
            [0.6, 12, 1],
        ]) {
            const light = new PointLight(`light${lights.length}`, new Vector3(x, 1.6, z), scene);
            light.range = range;
            container.addLight(light);
            lights.push(light);
        }
        return lights;
    }

    // The lights each depth slice can light (the lights in its range of indices)
    function LightsBySlice(container: ClusteredLightContainer): Set<PointLight>[] {
        const internals = container as any;
        const ranges: Float32Array = internals._sliceRanges;
        const activeLights: PointLight[] = internals._activeLights;
        const slices: Set<PointLight>[] = [];
        for (let slice = 0; slice < container.depthSlices; slice++) {
            const lights = new Set<PointLight>();
            for (let index = ranges[slice * 2]; index <= ranges[slice * 2 + 1]; index++) {
                lights.add(activeLights[index]);
            }
            slices.push(lights);
        }
        return slices;
    }

    // The slices of the lights that do light each slice in the view of a camera
    function LitSlices(container: ClusteredLightContainer, camera: Camera, lights: PointLight[]): Set<PointLight>[] {
        const internals = container as any;
        const slices: Set<PointLight>[] = Array.from({ length: container.depthSlices }, () => new Set<PointLight>());
        const view = camera.getViewMatrix();
        for (const light of lights) {
            const depth = Vector3.TransformCoordinates(light.position, view).z;
            const first = Math.max(internals._getSliceIndex(camera, depth - light.range), 0);
            const last = Math.min(internals._getSliceIndex(camera, depth + light.range), container.depthSlices - 1);
            for (let slice = first; slice <= last; slice++) {
                slices[slice].add(light);
            }
        }
        return slices;
    }

    function UpdateLightData(container: ClusteredLightContainer, camera: Camera | null = null): void {
        scene.incrementRenderId();
        container._updateBatches(camera);
        (container as any)._updateLightData();
    }

    describe("multiview", () => {
        it("gives each eye its tile masks: an instance of the light proxy per light and eye, the second eye from the view of the first", () => {
            const rig = CreateRig(scene, true);
            const container = new ClusteredLightContainer("cluster", [], scene);
            const lights = CreateLights(container);
            UpdateLightData(container);
            const internals = container as any;

            // the masks of each eye follow each other
            const batches = internals._tileMaskBatches;
            expect(internals._tileMaskTexture.getSize()).toEqual({ width: container.horizontalTiles, height: container.verticalTiles * batches * 2 });
            expect(internals._proxyMesh.thinInstanceCount).toBe(lights.length * 2);
            expect(internals._tileMaskEyesUniform.asArray()).toEqual([2, batches]);
            // the tile mask renders the view of the first eye (the texture has no camera of its own)
            expect(internals._tileMaskTexture.activeCamera).toBeNull();

            // the proxy instance of the second eye finds the light where the second eye alone finds it: same view position and projection
            const firstView = rig.eyes[0].getViewMatrix();
            const secondView = rig.eyes[1].getViewMatrix();
            for (const light of lights) {
                const inFirstEye = Vector3.TransformCoordinates(light.position, firstView);
                const fromFirstEye = Vector3.TransformCoordinates(inFirstEye, internals._secondEyeView);
                const inSecondEye = Vector3.TransformCoordinates(light.position, secondView);
                expect(fromFirstEye.subtract(inSecondEye).length()).toBeLessThan(1e-5);
            }
            expect(internals._secondEyeProjection.asArray()).toEqual(rig.eyes[1].getProjectionMatrix().asArray());
        });

        it("lets each depth slice light what lights it in either eye", () => {
            const rig = CreateRig(scene, true);
            const container = new ClusteredLightContainer("cluster", [], scene);
            const lights = CreateLights(container);
            UpdateLightData(container);
            const together = LightsBySlice(container);

            let differences = 0;
            const alone = rig.eyes.map((eye) => LitSlices(container, eye, lights));
            for (let slice = 0; slice < container.depthSlices; slice++) {
                for (const eyeSlices of alone) {
                    for (const light of eyeSlices[slice]) {
                        expect(together[slice].has(light)).toBe(true);
                    }
                }
                // the scene tells the eyes apart: the slices of a light differ from an eye to the other
                if ([...alone[0][slice]].some((light) => !alone[1][slice].has(light))) {
                    differences++;
                }
            }
            expect(differences).toBeGreaterThan(0);
        });

        it("goes back to a single view, keeping the room of the second eye", () => {
            const rig = CreateRig(scene, true);
            const container = new ClusteredLightContainer("cluster", [], scene);
            const lights = CreateLights(container);
            UpdateLightData(container);
            const internals = container as any;
            const texture = internals._tileMaskTexture;

            // a single view (a spectator camera)
            const single = new FreeCamera("single", new Vector3(0, 1.6, 0), scene);
            scene.activeCamera = single;
            UpdateLightData(container);
            expect(internals._tileMaskTexture).toBe(texture);
            expect(internals._proxyMesh.thinInstanceCount).toBe(lights.length);
            expect(internals._tileMaskEyesUniform.x).toBe(1);
            expect(LightsBySlice(container).every((slice, index) => [...LitSlices(container, single, lights)[index]].every((light) => slice.has(light)))).toBe(true);

            // and both eyes again: no new texture
            scene.activeCamera = rig.parent;
            UpdateLightData(container);
            expect(internals._tileMaskTexture).toBe(texture);
            expect(internals._proxyMesh.thinInstanceCount).toBe(lights.length * 2);

            // a camera given to the container renders its own view
            UpdateLightData(container, rig.eyes[1]);
            expect(internals._proxyMesh.thinInstanceCount).toBe(lights.length);
            expect(internals._tileMaskTexture.activeCamera).toBe(rig.eyes[1]);
        });

        it("compiles the materials reading the masks of their eye", () => {
            // the defines of materials lit by clustered lights (rendered by a single view), and the multiview ones
            const rig = CreateRig(scene, false);
            const container = new ClusteredLightContainer("cluster", [], scene);
            CreateLights(container);
            const meshes = [new PBRMaterial("pbr", scene), new StandardMaterial("standard", scene)].map((material: Material) => {
                const mesh = CreateBox("box", {}, scene);
                mesh.position.z = 3;
                mesh.material = material;
                return mesh;
            });
            // NullEngine never makes the light data (a raw texture) ready
            vi.spyOn(container, "_isReady").mockReturnValue(true);
            scene.activeCamera = rig.eyes[0];
            // Babylon's shader preprocessor (includes, #if) over the shaders of the effect
            const preprocess = (shader: string, isFragment: boolean, defines: string) => {
                const options = {
                    defines: defines.split("\n"),
                    indexParameters: { maxSimultaneousLights: 4 },
                    isFragment,
                    shouldUseHighPrecisionShader: true,
                    supportsUniformBuffers: true,
                    shadersRepository: "",
                    includesShadersStore: ShaderStore.IncludesShadersStore,
                    processor: null,
                    version: "300",
                    platformName: "WEBGL2",
                    processingContext: null,
                } as unknown as _IProcessingOptions;
                let code = "";
                PreProcess(ShaderStore.ShadersStore[shader + (isFragment ? "PixelShader" : "VertexShader")], options, (result) => (code = result), engine);
                return code.replace(/\s+/g, "");
            };
            for (const [mesh, shader] of [
                [meshes[0], "pbr"],
                [meshes[1], "default"],
            ] as const) {
                mesh.material!.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                const defines = mesh.subMeshes[0].effect!.defines;
                expect(defines).toContain("#define CLUSTLIGHT0");
                // each eye reads its masks, and finds the depth slice of a fragment in its own view
                const multiview = defines + "\n#define MULTIVIEW";
                expect(preprocess(shader, true, multiview)).toContain("tilePosition.y+=maskHeight*int(lightData.w)*int(vEyeLayer);");
                expect(preprocess(shader, false, multiview)).toContain("vViewDepth=((gl_ViewID_OVR==0u?view:viewR)*worldPos).z;");
                // a single view: as before
                expect(preprocess(shader, true, defines)).not.toContain("vEyeLayer");
                expect(preprocess(shader, false, defines)).toMatch(/vViewDepth=\(view\*worldPos\)\.z;/);
            }
        });
    });

    describe("side-by-side viewports", () => {
        it("indexes the tiles of each eye in its own viewport, as the eye rendered alone in a framebuffer the size of its viewport", () => {
            const rig = CreateRig(scene, false);
            const container = new ClusteredLightContainer("cluster", [], scene);
            CreateLights(container);
            const ubo = (container as any)._uniformBuffer;
            const bound = (camera: Camera) => {
                const update = vi.spyOn(ubo, "updateFloat4");
                engine.setViewport(camera.viewport);
                container.transferToEffect(null as any, "0");
                const values = (name: string) => update.mock.calls.find((call) => call[0] === name)!.slice(1, 5);
                const result = { lightData: values("vLightData"), sliceData: values("vSliceData") };
                update.mockRestore();
                return result;
            };

            const [left, right] = rig.eyes.map(bound);
            // half the canvas wide: the 64 tiles of an eye cover its 64 pixels
            expect(left.lightData.slice(0, 2)).toEqual([container.horizontalTiles / 64, container.verticalTiles / 128]);
            expect(right.lightData.slice(0, 2)).toEqual(left.lightData.slice(0, 2));
            expect(left.sliceData.slice(2)).toEqual([0, 0]);
            expect(right.sliceData.slice(2)).toEqual([64, 0]);

            // an eye alone, in a framebuffer of its own the size of its viewport
            const alone = new NullEngine({ renderWidth: 64, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1 });
            alone.setViewport(new Viewport(0, 0, 1, 1));
            const viewport = alone._getViewportInFragmentCoordinates();
            expect([container.horizontalTiles / viewport.width, container.verticalTiles / viewport.height]).toEqual(left.lightData.slice(0, 2));
            expect([viewport.x, viewport.y]).toEqual([0, 0]);
            alone.dispose();
        });

        it("renders the tile mask of each eye over the whole texture", () => {
            const rig = CreateRig(scene, false);
            const container = new ClusteredLightContainer("cluster", [], scene);
            CreateLights(container);
            const texture = container._updateBatches();
            expect(texture.ignoreCameraViewport).toBe(true);

            // each eye in turn: the tile mask renders the view of the eye, with a mask per eye
            for (const eye of rig.eyes) {
                scene.activeCamera = eye;
                container._updateBatches();
                expect((container as any)._proxyMesh.thinInstanceCount).toBe(container.lights.length);
            }
        });

        it("binds the lights of each eye for its viewport when the scene renders the rig", () => {
            const rig = CreateRig(scene, false);
            const container = new ClusteredLightContainer("cluster", [], scene);
            CreateLights(container);
            // NullEngine does not complete the proxy ShaderMaterial's async initialization, so stub container readiness (#19375).
            vi.spyOn(container, "_isReady").mockReturnValue(true);
            const mesh = CreateBox("box", {}, scene);
            mesh.position.z = 3;
            mesh.material = new PBRMaterial("pbr", scene);

            const origins: number[][] = [];
            const transfer = container.transferToEffect;
            vi.spyOn(container, "transferToEffect").mockImplementation((effect, lightIndex) => {
                const viewport = engine._getViewportInFragmentCoordinates();
                origins.push([scene.activeCamera === rig.eyes[0] ? 0 : 1, viewport.x, viewport.y, viewport.width, viewport.height]);
                return transfer.call(container, effect, lightIndex);
            });
            scene.render();

            expect(origins.length).toBeGreaterThan(0);
            for (const [eye, x, y, width, height] of origins) {
                expect([x, y, width, height]).toEqual([eye * 64, 0, 64, 128]);
            }
            expect(new Set(origins.map((origin) => origin[0]))).toEqual(new Set([0, 1]));
        });
    });

    it("binds a single view as before: the tiles cover the framebuffer", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 1.6, 0), scene);
        scene.activeCamera = camera;
        const container = new ClusteredLightContainer("cluster", [], scene);
        CreateLights(container);
        UpdateLightData(container);
        const update = vi.spyOn((container as any)._uniformBuffer, "updateFloat4");
        engine.setViewport(camera.viewport);
        container.transferToEffect(null as any, "0");
        expect(update).toHaveBeenCalledWith(
            "vLightData",
            container.horizontalTiles / engine.getRenderWidth(),
            container.verticalTiles / engine.getRenderHeight(),
            container.verticalTiles,
            (container as any)._tileMaskBatches,
            "0"
        );
        expect(update.mock.calls.find((call) => call[0] === "vSliceData")!.slice(3, 5)).toEqual([0, 0]);
        expect((container as any)._proxyMesh.thinInstanceCount).toBe(container.lights.length);
        expect((container as any)._tileMaskTexture.getSize().height).toBe(container.verticalTiles * (container as any)._tileMaskBatches);
    });
});
