import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { type Effect } from "core/Materials/effect";
import { type IColor3Like } from "core/Maths/math.like";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

// OpenPBR binds punctual lights with their specular data whatever their specular color, and PBRMaterial without it under a black
// specular light, so the binds of a light can alternate between the two during a render.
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
     * Creates a hemispheric light and records the values uploaded to its uniform buffer, with the light's own transferToEffect.
     * @param useUbo whether the light's data is in a uniform buffer
     * @returns the light, the updates of the buffer, and the last value uploaded to a uniform
     */
    const createLight = (useUbo: boolean) => {
        const light = new HemisphericLight("light", new Vector3(0, 1, 0), scene);
        const uniformBuffer = light._uniformBuffer;
        vi.spyOn(uniformBuffer, "useUbo", "get").mockReturnValue(useUbo);
        vi.spyOn(uniformBuffer, "bindToEffect").mockImplementation(() => {});
        vi.spyOn(uniformBuffer, "bindUniformBuffer").mockImplementation(() => {});
        vi.spyOn(light, "transferTexturesToEffect").mockImplementation(() => light);
        const update = vi.spyOn(uniformBuffer, "update").mockImplementation(() => {});
        // The values uploaded, by uniform, copied as the light reuses the colors and vectors it uploads
        const uploaded: Record<string, number[][]> = {};
        const record = (name: string, values: number[]) => (uploaded[name] ??= []).push(values);
        vi.spyOn(uniformBuffer, "updateFloat4").mockImplementation((name, x, y, z, w) => record(name, [x, y, z, w]));
        vi.spyOn(uniformBuffer, "updateColor3").mockImplementation((name, color: IColor3Like) => record(name, [color.r, color.g, color.b]));
        vi.spyOn(uniformBuffer, "updateColor4").mockImplementation((name, color: IColor3Like, alpha) => record(name, [color.r, color.g, color.b, alpha]));
        const lastUploaded = (uniform: string) => uploaded[uniform]?.at(-1);
        return { light, update, lastUploaded };
    };

    const effect = {} as Effect;

    it("updates a uniform buffer once per render while the binds keep using the specular data, or not", () => {
        const { light, update } = createLight(true);
        for (let bind = 0; bind < 3; bind++) {
            light._bindLight(0, scene, effect, true);
        }
        expect(update).toHaveBeenCalledTimes(1);
        scene.incrementRenderId();
        for (let bind = 0; bind < 3; bind++) {
            light._bindLight(0, scene, effect, false);
        }
        expect(update).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])("uploads the data of the light's own type changed during the render when the next bind uses the specular data: %s", (nextUsesSpecular) => {
        const { light, lastUploaded } = createLight(true);
        light._bindLight(0, scene, effect, !nextUsesSpecular);
        // As a rendering group callback, between a group that binds the light with its specular data and one that doesn't, or
        // the other way round: what HemisphericLight.transferToEffect uploads, and not the data of every light.
        light.direction.set(0, 0, 1);
        light.groundColor.set(0.5, 0.25, 0);
        light._bindLight(0, scene, effect, nextUsesSpecular);
        expect(lastUploaded("vLightData")).toEqual([0, 0, 1, 0]);
        expect(lastUploaded("vLightGround")).toEqual([0.5, 0.25, 0]);
    });

    it.each([true, false])("uploads the light's intensity and radius changed during the render when the next bind uses the specular data: %s", (nextUsesSpecular) => {
        const { light, lastUploaded } = createLight(true);
        light._bindLight(0, scene, effect, !nextUsesSpecular);
        light.intensity = 2;
        light.radius = 0.5;
        light._bindLight(0, scene, effect, nextUsesSpecular);
        expect(lastUploaded("vLightDiffuse")).toEqual([2, 2, 2, Number.MAX_VALUE]);
        expect(lastUploaded("vLightGround")).toEqual([0, 0, 0]);
        if (nextUsesSpecular) {
            expect(lastUploaded("vLightSpecular")).toEqual([2, 2, 2, 0.5]);
        }
    });

    it("updates the uniforms for every bind without a uniform buffer", () => {
        const { light, update } = createLight(false);
        for (const useSpecular of [false, true, false, true]) {
            light._bindLight(0, scene, effect, useSpecular);
        }
        expect(update).toHaveBeenCalledTimes(4);
    });
});
