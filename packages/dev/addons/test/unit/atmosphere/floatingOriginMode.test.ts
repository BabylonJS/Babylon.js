import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Culling/ray";
import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type UniformBuffer } from "core/Materials/uniformBuffer";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { Atmosphere } from "../../../src/atmosphere/atmosphere";
import { type IAtmosphereOptions } from "../../../src/atmosphere/atmosphereOptions";
import { AtmospherePerCameraVariables } from "../../../src/atmosphere/atmospherePerCameraVariables";

const PluginName = "AtmospherePBRMaterialPlugin";

// The atmosphere refuses WebGL 1, which is what NullEngine reports.
class WebGL2NullEngine extends NullEngine {
    public override get version(): number {
        return 2;
    }
}

describe("Atmosphere floating origin options", () => {
    let engine: WebGL2NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new WebGL2NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine, { useFloatingOrigin: true });
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        scene.dispose();
        engine.dispose();
    });

    function CreateAtmosphere(options?: IAtmosphereOptions): Atmosphere {
        const light = new DirectionalLight("light", new Vector3(0, -1, 0), scene);
        return new Atmosphere("atmosphere", scene, [light], options);
    }

    function CreateCamera(position: Vector3): FreeCamera {
        const camera = new FreeCamera("camera", position, scene);
        scene.activeCamera = camera;
        camera.getViewMatrix(true);
        return camera;
    }

    // As the scene does before it renders the meshes of a camera.
    function RenderCameraPass(camera: Camera) {
        scene.onBeforeCameraRenderObservable.notifyObservers(camera);
    }

    // The origin offset the PBR plugin binds for the next mesh.
    function BindPbrOriginOffset(): Vector3 {
        const material = new PBRMaterial("mat", scene);
        const plugin = material.pluginManager?.getPlugin(PluginName) as { bindForSubMesh: (uniformBuffer: UniformBuffer) => void } | null;
        expect(plugin).not.toBeNull();

        const captured = new Vector3();
        const uniformBuffer = {
            currentEffect: null,
            updateVector3: (name: string, value: { x: number; y: number; z: number }) => {
                if (name === "originOffsetKm") {
                    captured.set(value.x, value.y, value.z);
                }
            },
            updateFloat4: () => {},
            setTexture: () => {},
        } as unknown as UniformBuffer;
        plugin!.bindForSubMesh(uniformBuffer);
        material.dispose();
        return captured;
    }

    it("supports ground-level floating-origin cameras when world origin is not the planet center", () => {
        const { planetRadius, planetRadiusWithOffset, atmosphereRadius } = CreateAtmosphere().physicalProperties;
        const camera = CreateCamera(new Vector3(0, 1.7, 0));
        const variables = new AtmospherePerCameraVariables();

        variables.update(camera, planetRadius, planetRadiusWithOffset, atmosphereRadius, Vector3.DownReadOnly, 0);
        expect(variables.isWorldOriginAtPlanetCenter).toBe(true);
        expect(variables.cameraHeight).toBeCloseTo(0.0017 - planetRadius, 4);

        variables.update(camera, planetRadius, planetRadiusWithOffset, atmosphereRadius, Vector3.DownReadOnly, 0, null, false);
        expect(variables.isWorldOriginAtPlanetCenter).toBe(false);
        expect(variables.cameraHeight).toBeCloseTo(0.0017, 4);
    });

    it("puts the camera and the PBR surfaces at the same origin height in the surface-origin convention", () => {
        const atmosphere = CreateAtmosphere({ isWorldOriginAtPlanetCenterInFloatingOriginMode: false, originHeight: 2 });
        const planetRadius = atmosphere.physicalProperties.planetRadius;
        const camera = CreateCamera(new Vector3(0, 1.7, 0));

        RenderCameraPass(camera);
        expect(atmosphere.cameraAtmosphereVariables.cameraHeight).toBeCloseTo(2.0017, 4);
        const offset = BindPbrOriginOffset();
        expect(offset.x).toBeCloseTo(0, 6);
        expect(offset.y).toBeCloseTo(planetRadius + 2.0017, 6);
        expect(offset.z).toBeCloseTo(0, 6);
    });

    it("takes the PBR floating origin offset from the active camera", () => {
        const atmosphere = CreateAtmosphere({ isWorldOriginAtPlanetCenterInFloatingOriginMode: false, originHeight: 2 });
        const camera = CreateCamera(new Vector3(1200, 2300, -3400));

        RenderCameraPass(camera);
        const offset = BindPbrOriginOffset();
        expect(offset.x).toBeCloseTo(1.2, 6);
        expect(offset.y).toBeCloseTo(2.3 + atmosphere.physicalProperties.planetRadius + 2, 6);
        expect(offset.z).toBeCloseTo(-3.4, 6);
        expect(Vector3.ZeroReadOnly.asArray()).toEqual([0, 0, 0]);
    });

    it("uses the atmosphere's origin settings when the PBR surfaces bind before the first camera update", () => {
        const atmosphere = CreateAtmosphere();
        const planetRadius = atmosphere.physicalProperties.planetRadius;
        CreateCamera(new Vector3(0, 1.7, 0));
        expect(atmosphere.cameraAtmosphereVariables.hasUpdated).toBe(false);

        // The default globe convention: the floating origin offset alone, no planet radius.
        expect(BindPbrOriginOffset().y).toBeCloseTo(0.0017, 6);

        atmosphere.isWorldOriginAtPlanetCenterInFloatingOriginMode = false;
        atmosphere.originHeight = 2;
        expect(BindPbrOriginOffset().y).toBeCloseTo(planetRadius + 2.0017, 6);
    });

    it("applies an origin convention switched during a camera pass to the sky and the surfaces at the next pass", () => {
        const atmosphere = CreateAtmosphere();
        const planetRadius = atmosphere.physicalProperties.planetRadius;
        const camera = CreateCamera(new Vector3(0, 1.7, 0));
        atmosphere.onBeforeRenderLutsForCameraObservable.addOnce(() => {
            atmosphere.isWorldOriginAtPlanetCenterInFloatingOriginMode = false;
        });

        RenderCameraPass(camera);
        expect(atmosphere.isWorldOriginAtPlanetCenterInFloatingOriginMode).toBe(false);
        expect(atmosphere.cameraAtmosphereVariables.cameraHeight).toBeCloseTo(0.0017 - planetRadius, 4);
        expect(BindPbrOriginOffset().y).toBeCloseTo(0.0017, 6);

        RenderCameraPass(camera);
        expect(atmosphere.cameraAtmosphereVariables.cameraHeight).toBeCloseTo(0.0017, 4);
        expect(BindPbrOriginOffset().y).toBeCloseTo(planetRadius + 0.0017, 6);
    });
});
