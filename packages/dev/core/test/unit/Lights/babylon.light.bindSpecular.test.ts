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
        // The red component of each color uploaded, by uniform, recorded as the light reuses the colors it uploads
        const uploaded: Record<string, number[]> = {};
        const updateColor4 = vi.spyOn(uniformBuffer, "updateColor4").mockImplementation((name, color) => {
            (uploaded[name] ??= []).push(color.r);
        });
        const specularUpdates = () => updateColor4.mock.calls.filter(([name]) => name === "vLightSpecular").length;
        const lastUploaded = (uniform: string) => uploaded[uniform]?.at(-1);
        return { light, update, specularUpdates, lastUploaded };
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

    it.each([
        ["intensity", (light: PointLight) => (light.intensity = 2)],
        ["diffuse color", (light: PointLight) => light.diffuse.set(2, 2, 2)],
    ] as const)("updates the light data of a uniform buffer again when the %s changes during the render", (_, change) => {
        const { light, update, specularUpdates, lastUploaded } = createLight(true);
        // An OpenPBR group, then a classic PBR group under a black specular light, as the light changes between them.
        light._bindLight(0, scene, effect, true);
        light._bindLight(0, scene, effect, false);
        expect(lastUploaded("vLightDiffuse")).toBe(1);
        change(light);
        light._bindLight(0, scene, effect, false);
        light._bindLight(0, scene, effect, false);
        expect(update).toHaveBeenCalledTimes(2);
        expect(lastUploaded("vLightDiffuse")).toBe(2);
        // The specular data held was written before the change, so the next effect that uses it updates it.
        expect(specularUpdates()).toBe(1);
        light._bindLight(0, scene, effect, true);
        light._bindLight(0, scene, effect, true);
        expect(update).toHaveBeenCalledTimes(3);
        expect(specularUpdates()).toBe(2);
    });

    it("updates the specular data of a uniform buffer again when the specular color changes during the render", () => {
        const { light, update, lastUploaded } = createLight(true);
        light._bindLight(0, scene, effect, true);
        light.specular.set(0.5, 0.5, 0.5);
        light._bindLight(0, scene, effect, false);
        expect(update).toHaveBeenCalledTimes(1);
        light._bindLight(0, scene, effect, true);
        expect(update).toHaveBeenCalledTimes(2);
        expect(lastUploaded("vLightSpecular")).toBe(0.5);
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
