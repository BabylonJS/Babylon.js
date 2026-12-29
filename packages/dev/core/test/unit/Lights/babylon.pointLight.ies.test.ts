import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { ClusteredLightContainer } from "core/Lights/Clustered/clusteredLightContainer";
import { Light } from "core/Lights/light";
import { PointLight } from "core/Lights/pointLight";
import { type ShadowLight } from "core/Lights/shadowLight";
import { SpotLight } from "core/Lights/spotLight";
import { type Effect } from "core/Materials/effect";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";

import "core/Lights/Clustered/clusteredLightingSceneComponent";
import { type Nullable } from "core/types";

// Pre-load shader modules that StandardMaterial dynamically imports during
// effect creation. Without these, the fire-and-forget import() may still be
// resolving when the test environment tears down, causing EnvironmentTeardownError.
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

/**
 * Matches a direction component by component, to 6 digits.
 * @param direction the expected direction
 * @returns the matchers
 */
function closeTo(direction: number[]): unknown[] {
    return direction.map((component) => expect.closeTo(component, 6));
}

describe("PointLight IES profile", () => {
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

    function loadedTexture(): Texture {
        const texture = new Texture(null, scene);
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
        return texture;
    }

    function boundFrame(light: PointLight): Matrix {
        const effect = { setMatrix: vi.fn(), setTexture: vi.fn(), getSamplers: () => ["iesLightTexture0"] };
        light.transferTexturesToEffect(effect as unknown as Effect, "0");
        expect(effect.setTexture).toHaveBeenCalledWith("iesLightTexture0", light.iesProfileTexture);
        expect(effect.setMatrix).toHaveBeenCalledTimes(1);
        const [name, matrix] = effect.setMatrix.mock.calls[0] as [string, Matrix];
        expect(name).toBe("iesLightMatrix0");
        return matrix;
    }

    it("binds the same frame for each effect until the parent, the handedness or the profile's width changes", () => {
        const parent = new TransformNode("parent", scene);
        parent.computeWorldMatrix(true);
        const light = new PointLight("point", Vector3.Zero(), scene);
        light.parent = parent;
        const profile = loadedTexture();
        const getSize = vi.spyOn(profile, "getSize").mockReturnValue({ width: 184, height: 1 } as ReturnType<Texture["getSize"]>);
        light.iesProfileTexture = profile;

        const first = boundFrame(light);
        const firstFlag = first.updateFlag;
        // The shaders read the width of the profile from the last element
        expect(first.m[15]).toBe(184);
        const again = boundFrame(light);
        expect(again).toBe(first);
        expect(again.updateFlag, "not computed again").toBe(firstFlag);

        parent.rotation.x = Math.PI;
        parent.computeWorldMatrix(true);
        const flipped = boundFrame(light);
        expect(flipped.updateFlag, "computed again for the parent").not.toBe(firstFlag);
        expect(Vector3.TransformNormal(new Vector3(0, 1, 0), flipped).asArray(), "up is the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        const flippedFlag = flipped.updateFlag;

        scene.useRightHandedSystem = true;
        expect(boundFrame(light).updateFlag, "computed again for the handedness").not.toBe(flippedFlag);
        getSize.mockReturnValue({ width: 256, height: 1 } as ReturnType<Texture["getSize"]>);
        expect(boundFrame(light).m[15]).toBe(256);
    });

    it("binds the profile once it is loaded, with the vertical angle 0 straight down, oriented by the parent", () => {
        const light = new PointLight("point", Vector3.Zero(), scene);
        // Nothing to bind without a profile, or before it loads
        const effect = { setMatrix: vi.fn(), setTexture: vi.fn(), getSamplers: () => ["iesLightTexture0"] };
        light.transferTexturesToEffect(effect as unknown as Effect, "0");
        light.iesProfileTexture = new Texture(null, scene);
        light.transferTexturesToEffect(effect as unknown as Effect, "0");
        expect(effect.setMatrix).not.toHaveBeenCalled();
        expect(effect.setTexture).not.toHaveBeenCalled();

        light.iesProfileTexture = loadedTexture();

        const frame = boundFrame(light);
        expect(Vector3.TransformNormal(new Vector3(0, -1, 0), frame).asArray(), "down is the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        expect(Vector3.TransformNormal(new Vector3(1, 0, 0), frame).asArray(), "X is the horizontal angle 0").toEqual(closeTo([1, 0, 0]));
        // Seen from above in a left-handed system, with X to the right, Z points up the screen: counterclockwise from X.
        expect(Vector3.TransformNormal(new Vector3(0, 0, 1), frame).asArray(), "Z is the horizontal angle 90").toEqual(closeTo([0, 1, 0]));

        // Half a turn around X turns the profile upside down.
        const parent = new TransformNode("parent", scene);
        parent.rotation.x = Math.PI;
        parent.computeWorldMatrix(true);
        light.parent = parent;
        const flipped = boundFrame(light);
        expect(Vector3.TransformNormal(new Vector3(0, 1, 0), flipped).asArray(), "up is the vertical angle 0").toEqual(closeTo([0, 0, 1]));
        expect(Vector3.TransformNormal(new Vector3(1, 0, 0), flipped).asArray(), "X is still the horizontal angle 0").toEqual(closeTo([1, 0, 0]));
    });

    it("updates the material defines when the profile is set, cleared and set again", () => {
        const light = new PointLight("point", Vector3.Zero(), scene);
        const mesh = CreateBox("mesh", {}, scene);
        const material = new StandardMaterial("mat", scene);
        mesh.material = material;
        const defines = () => {
            scene.incrementRenderId();
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            const materialDefines = mesh.subMeshes[0].materialDefines as unknown as Record<string, unknown>;
            return [materialDefines.POINTLIGHT0, materialDefines.IESLIGHTTEXTURE0];
        };

        expect(defines()).toEqual([true, false]);
        light.iesProfileTexture = loadedTexture();
        expect(defines()).toEqual([true, true]);
        light.iesProfileTexture = null;
        expect(defines()).toEqual([true, false]);
        light.iesProfileTexture = loadedTexture();
        expect(defines()).toEqual([true, true]);
    });

    it("keeps the scene from being ready while the profile loads", () => {
        const light = new PointLight("point", Vector3.Zero(), scene);
        const texture = new Texture(null, scene);
        vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(false);

        expect(light.areLightTexturesReady()).toBe(true);
        light.iesProfileTexture = texture;
        expect(light.areLightTexturesReady()).toBe(false);
    });

    it("disposes the profile with the light", () => {
        const light = new PointLight("point", Vector3.Zero(), scene);
        const texture = loadedTexture();
        const dispose = vi.spyOn(texture, "dispose");
        light.iesProfileTexture = texture;

        light.dispose();

        expect(dispose).toHaveBeenCalledTimes(1);
        expect(light.iesProfileTexture).toBeNull();
    });

    it("leaves a point light with a profile out of clustered lighting", () => {
        vi.spyOn(ClusteredLightContainer as unknown as { _GetEngineBatchSize: () => number }, "_GetEngineBatchSize").mockReturnValue(1);
        const light = new PointLight("point", Vector3.Zero(), scene);

        expect(ClusteredLightContainer.IsLightSupported(light)).toBe(true);
        light.iesProfileTexture = loadedTexture();
        expect(ClusteredLightContainer.IsLightSupported(light)).toBe(false);
    });
});

describe.each([
    ["PointLight", (scene: Scene) => new PointLight("light", Vector3.Zero(), scene)],
    ["SpotLight", (scene: Scene) => new SpotLight("light", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI, 1, scene)],
] as const)("%s IES profile texture", (_name, createLight: (scene: Scene) => ShadowLight & { iesProfileTexture: Nullable<BaseTexture> }) => {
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
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function texture(ready: boolean): Texture {
        const result = new Texture(null, scene);
        vi.spyOn(result, "isReady").mockReturnValue(ready);
        vi.spyOn(result, "isReadyOrNotBlocking").mockReturnValue(ready);
        return result;
    }

    it("keeps the anisotropic filtering of a texture shared with a material, and binds the profile without it on WebGL1 only", () => {
        const light = createLight(scene);
        const shared = texture(true);
        shared.anisotropicFilteringLevel = 8;
        const internalTexture = {} as InternalTexture;
        vi.spyOn(shared, "getInternalTexture").mockReturnValue(internalTexture);
        const material = new StandardMaterial("material", scene);
        material.diffuseTexture = shared;
        const setAnisotropicLevel = vi.spyOn(engine as unknown as { _setAnisotropicLevel: () => void }, "_setAnisotropicLevel").mockImplementation(() => {});
        vi.spyOn(engine as unknown as { _getTextureTarget: () => number }, "_getTextureTarget").mockReturnValue(3553);
        const version = vi.spyOn(engine, "version", "get");
        const bind = () => light.transferTexturesToEffect({ setMatrix: vi.fn(), setTexture: vi.fn(), getSamplers: () => ["iesLightTexture0"] } as unknown as Effect, "0");

        light.iesProfileTexture = shared;
        expect(shared.anisotropicFilteringLevel, "after the assignment").toBe(8);
        version.mockReturnValue(2);
        bind();
        expect(setAnisotropicLevel, "WebGL2 samples the profile at an explicit level of detail").not.toHaveBeenCalled();
        version.mockReturnValue(1);
        bind();
        expect(setAnisotropicLevel).toHaveBeenCalledWith(3553, internalTexture, 1);
        expect(shared.anisotropicFilteringLevel, "after a WebGL1 binding").toBe(8);

        light.iesProfileTexture = null;
        expect(shared.anisotropicFilteringLevel, "after the profile is cleared").toBe(8);
    });

    it("keeps its children when disposed without recursing, and disposes the profile", () => {
        const light = createLight(scene);
        const profile = texture(true);
        const disposeProfile = vi.spyOn(profile, "dispose");
        light.iesProfileTexture = profile;
        const child = new TransformNode("child", scene);
        child.parent = light;

        light.dispose(true);

        expect(child.isDisposed()).toBe(false);
        expect(disposeProfile).toHaveBeenCalledTimes(1);
        expect(light.iesProfileTexture).toBeNull();
    });

    it("leaves a clustered light container when it gets a profile", () => {
        // NullEngine doesn't support clustered lighting
        Object.assign(engine.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 24 });
        vi.spyOn(engine, "version", "get").mockReturnValue(2);
        vi.spyOn(ClusteredLightContainer, "IsLightSupported").mockReturnValue(true);
        const light = createLight(scene);
        const container = new ClusteredLightContainer("cluster", [light], scene);
        expect(container.lights).toContain(light);
        expect(scene.lights).not.toContain(light);

        light.iesProfileTexture = texture(true);

        expect(container.lights).not.toContain(light);
        expect(light._clusteredContainer).toBeNull();
        expect(scene.lights).toContain(light);
    });

    it("clones and serializes the profile", () => {
        const light = createLight(scene);
        light.iesProfileTexture = new Texture("profile.ies", scene);

        const clone = light.clone("clone") as unknown as { iesProfileTexture: Nullable<BaseTexture> };
        expect(clone.iesProfileTexture?.name).toBe("profile.ies");
        // A texture of its own, which it disposes with itself
        expect(clone.iesProfileTexture).not.toBe(light.iesProfileTexture);

        const parsed = Light.Parse(light.serialize(), scene) as unknown as { iesProfileTexture: Nullable<BaseTexture> };
        expect(parsed.iesProfileTexture?.name).toBe("profile.ies");
    });

    it("watches only a pending profile for its load, and stops watching a profile it replaces", () => {
        const light = createLight(scene);
        const first = texture(true);
        const second = texture(true);
        for (let i = 0; i < 4; i++) {
            light.iesProfileTexture = first;
            light.iesProfileTexture = second;
        }
        expect(first.onLoadObservable.hasObservers()).toBe(false);
        expect(second.onLoadObservable.hasObservers()).toBe(false);

        const pending = texture(false);
        light.iesProfileTexture = pending;
        expect(pending.onLoadObservable.hasObservers()).toBe(true);
        light.iesProfileTexture = first;
        expect(pending.onLoadObservable.hasObservers()).toBe(false);

        light.iesProfileTexture = pending;
        light.dispose();
        expect(pending.onLoadObservable.hasObservers()).toBe(false);
    });
});
