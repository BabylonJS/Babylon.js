import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Culling/ray";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type UniformBuffer } from "core/Materials/uniformBuffer";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { Atmosphere } from "../../../src/atmosphere/atmosphere";
import { AtmospherePerCameraVariables } from "../../../src/atmosphere/atmospherePerCameraVariables";

const PluginName = "AtmospherePBRMaterialPlugin";
const CameraTestPlanetRadiusKm = 6371;

class WebGL2NullEngine extends NullEngine {
    public override get version(): number {
        return 2;
    }
}

describe("Atmosphere floating origin options", () => {
    let engine: WebGL2NullEngine;

    beforeEach(() => {
        engine = new WebGL2NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        engine.dispose();
    });

    it("supports ground-level floating-origin cameras when world origin is not the planet center", () => {
        const scene = new Scene(engine, { useFloatingOrigin: true });
        const camera = new FreeCamera("camera", new Vector3(0, 1.7, 0), scene);
        const variables = new AtmospherePerCameraVariables();

        variables.update(camera, CameraTestPlanetRadiusKm, CameraTestPlanetRadiusKm + 0.01, CameraTestPlanetRadiusKm + 100, Vector3.DownReadOnly, 0, true);
        expect(variables.cameraHeight).toBeLessThan(-6000);

        variables.update(camera, CameraTestPlanetRadiusKm, CameraTestPlanetRadiusKm + 0.01, CameraTestPlanetRadiusKm + 100, Vector3.DownReadOnly, 0, false);
        expect(variables.cameraHeight).toBeCloseTo(0.0017, 4);
    });

    it("adds planet radius to PBR origin offset in floating origin when configured for ground-level origin", () => {
        const scene = new Scene(engine, { useFloatingOrigin: true });
        scene.floatingOriginOffset.copyFromFloats(1200, 2300, -3400);
        const light = new DirectionalLight("light", new Vector3(0, -1, 0), scene);
        const atmosphere = new Atmosphere("atmosphere", scene, [light], { isWorldOriginAtPlanetCenterInFloatingOriginMode: false });
        const material = new PBRMaterial("mat", scene);
        const plugin = material.pluginManager?.getPlugin(PluginName) as { bindForSubMesh: (uniformBuffer: UniformBuffer) => void } | null;
        expect(plugin).not.toBeNull();

        const captured = { x: 0, y: 0, z: 0 };
        const uniformBuffer = {
            currentEffect: null,
            updateVector3: (name: string, value: { x: number; y: number; z: number }) => {
                if (name === "originOffsetKm") {
                    captured.x = value.x;
                    captured.y = value.y;
                    captured.z = value.z;
                }
            },
            updateFloat2: () => {},
            setTexture: () => {},
        } as unknown as UniformBuffer;

        plugin!.bindForSubMesh(uniformBuffer);

        expect(captured.x).toBeCloseTo(1.2, 6);
        expect(captured.y).toBeCloseTo(2.3 + atmosphere.physicalProperties.planetRadius, 6);
        expect(captured.z).toBeCloseTo(-3.4, 6);
    });

    it("wires the atmosphere floating-origin option through the camera update path", () => {
        const scene = new Scene(engine, { useFloatingOrigin: true });
        const camera = new FreeCamera("camera", new Vector3(0, 1.7, 0), scene);
        const light = new DirectionalLight("light", new Vector3(0, -1, 0), scene);
        const atmosphere = new Atmosphere("atmosphere", scene, [light], { isWorldOriginAtPlanetCenterInFloatingOriginMode: false });

        let cameraHeight: number | null = null;
        const observer = atmosphere.onAfterUpdateVariablesForCameraObservable.add(() => {
            cameraHeight = atmosphere.cameraAtmosphereVariables.cameraHeight;
        });

        (atmosphere as unknown as { _updatePerCameraVariables: (camera: FreeCamera) => void })._updatePerCameraVariables(camera);
        atmosphere.onAfterUpdateVariablesForCameraObservable.remove(observer);

        expect(cameraHeight).not.toBeNull();
        expect(cameraHeight!).toBeCloseTo(0.0017, 4);
    });
});
