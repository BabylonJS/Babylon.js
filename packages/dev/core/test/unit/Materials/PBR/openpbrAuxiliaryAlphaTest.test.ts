import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { ShaderStore } from "core/Engines/shaderStore";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { SelectionOutlineLayer } from "core/Layers/selectionOutlineLayer";
import { Effect } from "core/Materials/effect";
import { Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Color3 } from "core/Maths/math.color";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { VolumetricLightScatteringPostProcess } from "core/PostProcesses/volumetricLightScatteringPostProcess";
import { Scene } from "core/scene";

import "core/Layers/effectLayerSceneComponent";
import "core/Rendering/outlineRenderer";
// Loaded up front so the effects the passes create do not import them after a test ends.
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/Shaders/glowMapGeneration.fragment";
import "core/Shaders/glowMapGeneration.vertex";
import "core/Shaders/outline.fragment";
import "core/Shaders/outline.vertex";
import "core/Shaders/selection.fragment";
import "core/Shaders/selection.vertex";
import "core/Shaders/volumetricLightScatteringPass.fragment";
import "core/Shaders/volumetricLightScatteringPass.vertex";
import "core/ShadersWGSL/glowMapGeneration.fragment";
import "core/ShadersWGSL/outline.fragment";
import "core/ShadersWGSL/selection.fragment";
import "core/ShadersWGSL/volumetricLightScatteringPass.fragment";

// The outline renderer, the effect layers, the selection outline layer and the volumetric light scattering pass alpha
// test the alpha channel of getAlphaTestTexture() alone. They must multiply it by the material's alpha test factor and
// compare it with the material's cutoff, as the color pass does.
describe("OpenPBRMaterial alpha test in the auxiliary passes", () => {
    let engine: Engine;
    let scene: Scene;
    let mesh: Mesh;
    let material: OpenPBRMaterial;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 5, -5), scene);
        camera.setTarget(Vector3.Zero());
        scene.activeCamera = camera;
        mesh = CreateGround("ground", { width: 1, height: 1 }, scene);

        // The color pass alpha tests the opacity texture's alpha times the geometry opacity and the texture's level:
        // 0.5 * 0.8 = 0.4, against a cutoff of 0.3.
        const texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
        texture.hasAlpha = true;
        texture.level = 0.8;
        vi.spyOn(texture, "isReady").mockReturnValue(true);
        material = new OpenPBRMaterial("mat", scene);
        material.transparencyMode = Material.MATERIAL_ALPHATEST;
        material.alphaCutOff = 0.3;
        material.geometryOpacity = 0.5;
        material.geometryOpacityTexture = texture;
        material.useGeometryOpacityFromTextureAlpha = true;
        mesh.material = material;
    });

    afterEach(() => {
        // The tests spy on Effect.prototype, which every effect shares.
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // The values the pass binds to its own effect, once it draws the mesh.
    const boundFloatsAsync = async (effectName: string) => {
        const setFloat = vi.spyOn(Effect.prototype, "setFloat");
        const bound = (uniform: string) =>
            setFloat.mock.calls.filter(([name], call) => name === uniform && (setFloat.mock.contexts[call] as Effect).name === effectName).map(([, value]) => value);
        await vi.waitFor(() => {
            scene.render();
            expect(bound("alphaTestFactor")).not.toEqual([]);
        });
        return { alphaTestFactor: bound("alphaTestFactor"), alphaCutOff: bound("alphaCutOff") };
    };

    // The defines of the last glow map effect created.
    const lastGlowMapDefines = (createEffect: MockInstance<Engine["createEffect"]>) => {
        const calls = createEffect.mock.calls.filter(([name]) => name === "glowMapGeneration");
        expect(calls).not.toEqual([]);
        return (calls[calls.length - 1][4] as string).split("\n");
    };

    it("binds the factor and the cutoff in the outline renderer", async () => {
        expect(material._getAlphaTestFactor()).toBeCloseTo(0.4);
        mesh.renderOutline = true;
        scene.getOutlineRenderer();

        const { alphaTestFactor, alphaCutOff } = await boundFloatsAsync("outline");
        expect(new Set(alphaTestFactor)).toEqual(new Set([material._getAlphaTestFactor()]));
        expect(new Set(alphaCutOff)).toEqual(new Set([0.3]));
    });

    it("binds the factor and the cutoff in the selection outline layer", async () => {
        const layer = new SelectionOutlineLayer("selection", scene, { useDepthOcclusion: false });
        layer.addSelection(mesh);

        const { alphaTestFactor, alphaCutOff } = await boundFloatsAsync("selection");
        expect(new Set(alphaTestFactor)).toEqual(new Set([material._getAlphaTestFactor()]));
        expect(new Set(alphaCutOff)).toEqual(new Set([0.3]));
    });

    it("binds the factor and the cutoff in the volumetric light scattering pass", async () => {
        new VolumetricLightScatteringPostProcess("vls", 1, scene.activeCamera, undefined, 4, undefined, engine, false, scene);

        const { alphaTestFactor, alphaCutOff } = await boundFloatsAsync("volumetricLightScatteringPass");
        expect(new Set(alphaTestFactor)).toEqual(new Set([material._getAlphaTestFactor()]));
        expect(new Set(alphaCutOff)).toEqual(new Set([0.3]));
    });

    it.each([
        ["glow", () => new GlowLayer("glow", scene)],
        ["highlight", () => new HighlightLayer("highlight", scene).addMesh(mesh, Color3.White())],
    ])("binds the factor and compiles the cutoff in the %s layer", async (_name, createLayer) => {
        const createEffect = vi.spyOn(engine, "createEffect");
        createLayer();

        const { alphaTestFactor } = await boundFloatsAsync("glowMapGeneration");
        expect(new Set(alphaTestFactor)).toEqual(new Set([material._getAlphaTestFactor()]));
        const defines = lastGlowMapDefines(createEffect);
        expect(defines).toContain("#define ALPHATEST");
        expect(defines).toContain("#define ALPHATESTVALUE 0.3");
    });

    it("compiles a cutoff of 1 as a float", () => {
        material.alphaCutOff = 1;
        const createEffect = vi.spyOn(engine, "createEffect");
        const layer = new GlowLayer("glow", scene) as unknown as { _thinEffectLayer: { _isSubMeshReady: (...args: unknown[]) => boolean } };
        layer._thinEffectLayer._isSubMeshReady(mesh.subMeshes[0], false, null);

        expect(lastGlowMapDefines(createEffect)).toContain("#define ALPHATESTVALUE 1.");
    });

    // The shaders compare the alpha times the factor with the cutoff, in GLSL and WGSL.
    it.each([
        ["outline", "alphaCutOff"],
        ["selection", "alphaCutOff"],
        ["volumetricLightScatteringPass", "alphaCutOff"],
        ["glowMapGeneration", "ALPHATESTVALUE"],
    ])("multiplies the alpha by the factor in the %s shaders", (shader, cutoff) => {
        const glsl = ShaderStore.ShadersStore[`${shader}PixelShader`];
        const wgsl = ShaderStore.ShadersStoreWGSL[`${shader}PixelShader`];
        // The stored shaders are minified, without spaces around operators.
        expect(glsl).toMatch(new RegExp(`\\.a\\s*\\*\\s*alphaTestFactor\\s*<\\s*${cutoff}\\)`));
        expect(wgsl).toMatch(new RegExp(`\\.a\\s*\\*\\s*uniforms\\.alphaTestFactor\\s*<\\s*(uniforms\\.)?${cutoff}\\)`));
    });
});
