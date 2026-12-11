import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { PointLight } from "core/Lights/pointLight";
import { type Effect } from "core/Materials/effect";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe("Light uniform buffer updates", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    /**
     * Creates a point light and counts the updates of its uniform buffer, stubbing what needs a real effect.
     * @param useUbo whether the light's data is in a uniform buffer
     * @returns the light, and the updates of the buffer and of its specular data
     */
    const createLight = (useUbo: boolean) => {
        const light = new PointLight("light", new Vector3(0, 1, 0), scene);
        const uniformBuffer = light._uniformBuffer;
        vi.spyOn(uniformBuffer, "useUbo", "get").mockReturnValue(useUbo);
        vi.spyOn(uniformBuffer, "bindToEffect").mockImplementation(() => {});
        vi.spyOn(uniformBuffer, "bindUniformBuffer").mockImplementation(() => {});
        vi.spyOn(light, "transferToEffect").mockImplementation(() => light);
        vi.spyOn(light, "transferTexturesToEffect").mockImplementation(() => light);
        const update = vi.spyOn(uniformBuffer, "update").mockImplementation(() => {});
        const updateColor4 = vi.spyOn(uniformBuffer, "updateColor4").mockImplementation(() => {});
        const specularUpdates = () => updateColor4.mock.calls.filter(([name]) => name === "vLightSpecular").length;
        return { light, update, specularUpdates };
    };

    const effect = {} as Effect;

    it("updates a uniform buffer once per render, with the specular data once an effect uses it", () => {
        const { light, update, specularUpdates } = createLight(true);
        // Effects that don't use the specular data (PBRMaterial under a black specular light) alternate with effects that do (OpenPBR).
        for (const useSpecular of [false, true, false, true, false]) {
            light._bindLight(0, scene, effect, useSpecular);
        }
        expect(update).toHaveBeenCalledTimes(2);
        expect(specularUpdates()).toBe(1);

        // The next render updates it again.
        scene.incrementRenderId();
        light._bindLight(0, scene, effect, true);
        light._bindLight(0, scene, effect, false);
        expect(update).toHaveBeenCalledTimes(3);
        expect(specularUpdates()).toBe(2);
    });

    it("updates the specular data of a uniform buffer again when the radius changes during the render", () => {
        const { light, update, specularUpdates } = createLight(true);
        light._bindLight(0, scene, effect, true);
        light._bindLight(0, scene, effect, false);
        // As between rendering groups.
        light.radius = 0.5;
        light._bindLight(0, scene, effect, false);
        expect(update).toHaveBeenCalledTimes(1);
        light._bindLight(0, scene, effect, true);
        light._bindLight(0, scene, effect, true);
        expect(update).toHaveBeenCalledTimes(2);
        expect(specularUpdates()).toBe(2);
    });

    it("updates the uniforms for every effect without a uniform buffer", () => {
        const { light, update, specularUpdates } = createLight(false);
        for (const useSpecular of [false, true, false, true]) {
            light._bindLight(0, scene, effect, useSpecular);
        }
        expect(update).toHaveBeenCalledTimes(4);
        expect(specularUpdates()).toBe(2);
    });
});
