import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { SpotLight } from "core/Lights/spotLight";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";

/**
 * Takes a world space direction to the photometric frame of an IES profile matrix, as the shaders do.
 * @param matrix the matrix
 * @param direction the direction from the light
 * @returns the direction in the photometric frame: x at the horizontal angle 0, y at 90 and z at the vertical angle 0
 */
function toPhotometricFrame(matrix: Matrix, direction: Vector3): number[] {
    return Vector3.TransformNormal(direction, matrix).asArray();
}

/**
 * Matches a direction component by component, to 6 digits.
 * @param direction the expected direction
 * @returns the matchers
 */
function closeTo(direction: number[]): unknown[] {
    return direction.map((component) => expect.closeTo(component, 6));
}

describe("SpotLight IES profile frame", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function frameOf(light: SpotLight): Matrix {
        light.computeTransformedInformation();
        return light._computeIESProfileMatrixToRef(light.direction, new Matrix());
    }

    it("puts the vertical angle 0 along the direction and the horizontal angle 0 along X, with 90 counterclockwise seen from above", () => {
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, -2, 0), Math.PI, 1, scene);
        const frame = frameOf(light);

        expect(toPhotometricFrame(frame, new Vector3(0, -1, 0)), "down is the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        expect(toPhotometricFrame(frame, new Vector3(1, 0, 0)), "X is the horizontal angle 0").toEqual(closeTo([1, 0, 0]));
        // Seen from above in a left-handed system, with X to the right, Z points up the screen: counterclockwise from X.
        expect(toPhotometricFrame(frame, new Vector3(0, 0, 1)), "Z is the horizontal angle 90").toEqual(closeTo([0, 1, 0]));
    });

    it("keeps the horizontal angle 90 counterclockwise seen from above in a right-handed system", () => {
        scene.useRightHandedSystem = true;
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI, 1, scene);
        const frame = frameOf(light);

        expect(toPhotometricFrame(frame, new Vector3(1, 0, 0)), "X is the horizontal angle 0").toEqual(closeTo([1, 0, 0]));
        // In a right-handed system, -Z points up the screen seen from above.
        expect(toPhotometricFrame(frame, new Vector3(0, 0, -1)), "-Z is the horizontal angle 90").toEqual(closeTo([0, 1, 0]));
    });

    it("turns the profile around the direction with the parent and falls back to Z for a direction along X", () => {
        const parent = new TransformNode("parent", scene);
        parent.rotation.y = Math.PI / 2;
        parent.computeWorldMatrix(true);
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI, 1, scene);
        light.parent = parent;
        const frame = frameOf(light);

        // A quarter turn around Y takes the local X axis to -Z.
        expect(toPhotometricFrame(frame, new Vector3(0, -1, 0)), "down is still the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        expect(toPhotometricFrame(frame, new Vector3(0, 0, -1)), "the parent's X axis is the horizontal angle 0").toEqual(closeTo([1, 0, 0]));

        const sideways = new SpotLight("sideways", Vector3.Zero(), new Vector3(1, 0, 0), Math.PI, 1, scene);
        const sidewaysFrame = frameOf(sideways);
        expect(toPhotometricFrame(sidewaysFrame, new Vector3(1, 0, 0)), "X is the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        expect(toPhotometricFrame(sidewaysFrame, new Vector3(0, 0, 1)), "Z is the horizontal angle 0").toEqual(closeTo([1, 0, 0]));
    });

    it("binds the frame with the profile texture", () => {
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, 0, 1), Math.PI, 1, scene);
        const texture = new Texture(null, scene);
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        light.iesProfileTexture = texture;
        const effect = { setMatrix: vi.fn(), setTexture: vi.fn(), getSamplers: () => ["iesLightTexture0", "iesLightTexture2"] };

        light.transferTexturesToEffect(effect as unknown as Effect, "2");

        expect(effect.setTexture).toHaveBeenCalledWith("iesLightTexture2", texture);
        expect(effect.setMatrix).toHaveBeenCalledTimes(1);
        const [name, matrix] = effect.setMatrix.mock.calls[0] as [string, Matrix];
        expect(name).toBe("iesLightMatrix2");
        expect(toPhotometricFrame(matrix, new Vector3(0, 0, 1)), "the direction is the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        expect(toPhotometricFrame(matrix, new Vector3(1, 0, 0)), "X is the horizontal angle 0").toEqual(closeTo([1, 0, 0]));
    });

    it("computes the frame again only when the parent, the direction, the handedness or the profile's width changes", () => {
        const parent = new TransformNode("parent", scene);
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, 0, 1), Math.PI, 1, scene);
        light.parent = parent;
        parent.computeWorldMatrix(true);
        const texture = new Texture(null, scene);
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        const getSize = vi.spyOn(texture, "getSize").mockReturnValue({ width: 184, height: 360 } as ReturnType<Texture["getSize"]>);
        light.iesProfileTexture = texture;
        const bind = () => {
            const effect = { setMatrix: vi.fn(), setTexture: vi.fn(), getSamplers: () => ["iesLightTexture0", "iesLightTexture2"] };
            light.transferTexturesToEffect(effect as unknown as Effect, "0");
            const matrix = effect.setMatrix.mock.calls[0][1] as Matrix;
            return { matrix, updateFlag: matrix.updateFlag };
        };

        const first = bind();
        // The shaders read the width of the profile from the last element
        expect(first.matrix.m[15]).toBe(184);
        // Binding again, for another effect, binds the same frame without computing it again
        expect(bind()).toEqual(first);

        parent.rotation.z = Math.PI / 2;
        parent.computeWorldMatrix(true);
        const rolled = bind();
        expect(rolled.updateFlag).not.toBe(first.updateFlag);
        // The parent's X axis, now +Y, is the horizontal angle 0, so X is the horizontal angle 270
        expect(toPhotometricFrame(rolled.matrix, new Vector3(1, 0, 0)), "X after the roll").toEqual(closeTo([0, -1, 0]));
        expect(bind()).toEqual(rolled);

        light.direction.copyFromFloats(0, 1, 0);
        const turned = bind();
        expect(turned.updateFlag).not.toBe(rolled.updateFlag);
        expect(toPhotometricFrame(turned.matrix, new Vector3(-1, 0, 0)), "the new direction, -X after the roll").toEqual(closeTo([0, 0, 1]));

        scene.useRightHandedSystem = true;
        const rightHanded = bind();
        expect(rightHanded.updateFlag).not.toBe(turned.updateFlag);

        getSize.mockReturnValue({ width: 256, height: 512 } as ReturnType<Texture["getSize"]>);
        expect(bind().matrix.m[15]).toBe(256);
    });

    it("keeps the anisotropic filtering of a texture shared with a material, and binds the profile without it on WebGL1 only", () => {
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, 0, 1), Math.PI, 1, scene);
        const texture = new Texture(null, scene);
        texture.anisotropicFilteringLevel = 8;
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        const internalTexture = {} as InternalTexture;
        vi.spyOn(texture, "getInternalTexture").mockReturnValue(internalTexture);
        const material = new StandardMaterial("material", scene);
        material.diffuseTexture = texture;
        const setAnisotropicLevel = vi.spyOn(engine as unknown as { _setAnisotropicLevel: () => void }, "_setAnisotropicLevel").mockImplementation(() => {});
        vi.spyOn(engine as unknown as { _getTextureTarget: () => number }, "_getTextureTarget").mockReturnValue(3553);
        const version = vi.spyOn(engine, "version", "get");
        const bind = () => light.transferTexturesToEffect({ setMatrix: vi.fn(), setTexture: vi.fn(), getSamplers: () => ["iesLightTexture0"] } as unknown as Effect, "0");

        light.iesProfileTexture = texture;
        expect(texture.anisotropicFilteringLevel, "after the assignment").toBe(8);

        version.mockReturnValue(2);
        bind();
        expect(setAnisotropicLevel, "WebGL2 samples the profile at an explicit level of detail").not.toHaveBeenCalled();
        version.mockReturnValue(1);
        bind();
        expect(setAnisotropicLevel).toHaveBeenCalledWith(3553, internalTexture, 1);
        expect(texture.anisotropicFilteringLevel, "after a WebGL1 binding").toBe(8);

        light.iesProfileTexture = null;
        expect(texture.anisotropicFilteringLevel, "after the profile is cleared").toBe(8);
        expect(material.diffuseTexture.anisotropicFilteringLevel).toBe(8);
    });
});
