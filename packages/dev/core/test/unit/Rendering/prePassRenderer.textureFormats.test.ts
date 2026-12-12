import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { Constants } from "core/Engines/constants";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { Vector3 } from "core/Maths/math.vector";
import { PostProcess } from "core/PostProcesses/postProcess";
import { PrePassRenderer } from "core/Rendering/prePassRenderer";
import "core/Rendering/prePassRendererSceneComponent";
import { Scene } from "core/scene";
import "core/Shaders/pass.fragment";

describe("PrePassRenderer texture formats", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;
    let prePassRenderer: PrePassRenderer;

    beforeEach(() => {
        engine = new NullEngine();
        // The prepass renderer needs multiple draw buffers, which the null engine does not report.
        engine.getCaps().drawBuffersExtension = true;
        // The null engine cannot create the prepass textures and attachments.
        vi.spyOn(PrePassRenderTarget.prototype, "updateCount").mockImplementation(() => {});
        vi.spyOn(engine, "buildTextureLayout").mockReturnValue([]);
        scene = new Scene(engine);
        camera = new FreeCamera("camera", Vector3.Zero(), scene);
        scene.activeCamera = camera;
        prePassRenderer = scene.enablePrePassRenderer()!;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    // Requires the textures through a camera post-process, as the effects using the prepass do, and updates the prepass.
    const requireTextures = (texturesRequired: number[]) => {
        const postProcess = new PostProcess("effect", "pass", null, null, 1, camera);
        postProcess._prePassEffectConfiguration = { name: "effect", enabled: false, texturesRequired };
        prePassRenderer._updateForCamera(camera);
    };

    // The type and format of each prepass texture, after the color texture.
    const layout = () =>
        prePassRenderer["_mrtLayout"].slice(1).map((type: number, index: number) => ({
            type,
            textureType: prePassRenderer["_mrtTypes"][index + 1],
            textureFormat: prePassRenderer["_mrtFormats"][index + 1],
        }));

    it("describes each texture type at the index of its constant", () => {
        const types = [
            Constants.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE,
            Constants.PREPASS_POSITION_TEXTURE_TYPE,
            Constants.PREPASS_VELOCITY_TEXTURE_TYPE,
            Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE,
            Constants.PREPASS_COLOR_TEXTURE_TYPE,
            Constants.PREPASS_DEPTH_TEXTURE_TYPE,
            Constants.PREPASS_NORMAL_TEXTURE_TYPE,
            Constants.PREPASS_ALBEDO_SQRT_TEXTURE_TYPE,
            Constants.PREPASS_WORLD_NORMAL_TEXTURE_TYPE,
            Constants.PREPASS_LOCAL_POSITION_TEXTURE_TYPE,
            Constants.PREPASS_SCREENSPACE_DEPTH_TEXTURE_TYPE,
            Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE,
            Constants.PREPASS_ALBEDO_TEXTURE_TYPE,
            Constants.PREPASS_NORMALIZED_VIEW_DEPTH_TEXTURE_TYPE,
            Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE,
        ];
        for (const type of types) {
            expect(PrePassRenderer.TextureFormats[type]?.purpose, `texture type ${type}`).toBe(type);
        }
    });

    it("provides the irradiance texture", () => {
        requireTextures([Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE]);

        expect(prePassRenderer.getIndex(Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE)).toBe(1);
        expect(layout()).toEqual([{ type: Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: Constants.TEXTUREFORMAT_RGBA }]);
    });

    it("doesn't provide the albedo and normalized view depth textures, which materials don't write for it", () => {
        requireTextures([Constants.PREPASS_ALBEDO_TEXTURE_TYPE, Constants.PREPASS_NORMALIZED_VIEW_DEPTH_TEXTURE_TYPE, Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE]);

        expect(prePassRenderer.getIndex(Constants.PREPASS_ALBEDO_TEXTURE_TYPE)).toBe(-1);
        expect(prePassRenderer.getIndex(Constants.PREPASS_NORMALIZED_VIEW_DEPTH_TEXTURE_TYPE)).toBe(-1);
        expect(layout()).toEqual([{ type: Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: Constants.TEXTUREFORMAT_RGBA }]);
    });
});
