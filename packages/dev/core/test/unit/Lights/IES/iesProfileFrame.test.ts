import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { SpotLight } from "core/Lights/spotLight";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";

// Pre-load the shader modules that StandardMaterial and PBRMaterial import dynamically during effect creation. Without them, the
// fire-and-forget import() may still be resolving when the test environment tears down.
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/pbr.vertex";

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
        const effect = { setMatrix: vi.fn(), setTexture: vi.fn() };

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
            const effect = { setMatrix: vi.fn(), setTexture: vi.fn() };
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

    it("keeps the anisotropic filtering of a texture shared with a material, and leaves its binding to the engine", () => {
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, 0, 1), Math.PI, 1, scene);
        const texture = new Texture(null, scene);
        texture.anisotropicFilteringLevel = 8;
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        const material = new StandardMaterial("material", scene);
        material.diffuseTexture = texture;
        const setAnisotropicLevel = vi.spyOn(engine as unknown as { _setAnisotropicLevel: () => void }, "_setAnisotropicLevel");
        const version = vi.spyOn(engine, "version", "get");
        const bind = () => light.transferTexturesToEffect({ setMatrix: vi.fn(), setTexture: vi.fn() } as unknown as Effect, "0");

        light.iesProfileTexture = texture;
        expect(texture.anisotropicFilteringLevel, "after the assignment").toBe(8);
        for (const webGLVersion of [1, 2]) {
            version.mockReturnValue(webGLVersion);
            bind();
            expect(texture.anisotropicFilteringLevel, `after a WebGL${webGLVersion} binding`).toBe(8);
        }
        // The engine binds the texture with its own level: the light changes no texture state of its own
        expect(setAnisotropicLevel).not.toHaveBeenCalled();

        light.iesProfileTexture = null;
        expect(texture.anisotropicFilteringLevel, "after the profile is cleared").toBe(8);
        expect(material.diffuseTexture.anisotropicFilteringLevel).toBe(8);
    });

    it("reads the profile with texture2DLodEXT on WebGL1 when EXT_shader_texture_lod is there, and only with a profile", () => {
        const light = new SpotLight("spot", Vector3.Zero(), new Vector3(0, 0, 1), Math.PI, 1, scene);
        const mesh = CreateBox("box", {}, scene);
        const version = vi.spyOn(engine, "version", "get");
        const caps = engine.getCaps();
        const profile = new Texture(null, scene);
        vi.spyOn(profile, "isReady").mockReturnValue(true);
        vi.spyOn(profile, "isReadyOrNotBlocking").mockReturnValue(true);
        const defines = (material: StandardMaterial | PBRMaterial) => {
            mesh.material = material;
            scene.incrementRenderId();
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            return (mesh.subMeshes[0].materialDefines as unknown as Record<string, unknown>).IESLIGHTTEXTURELOD;
        };

        for (const createMaterial of [() => new StandardMaterial("standard", scene), () => new PBRMaterial("pbr", scene)]) {
            light.iesProfileTexture = null;
            version.mockReturnValue(1);
            caps.textureLOD = true;
            expect(defines(createMaterial()), "without a profile").toBe(false);
            light.iesProfileTexture = profile;
            expect(defines(createMaterial()), "WebGL1 with the extension").toBe(true);
            caps.textureLOD = false;
            expect(defines(createMaterial()), "WebGL1 without the extension").toBe(false);
            version.mockReturnValue(2);
            caps.textureLOD = true;
            expect(defines(createMaterial()), "WebGL2 reads it at an explicit level of detail anyway").toBe(false);
        }
    });
});
