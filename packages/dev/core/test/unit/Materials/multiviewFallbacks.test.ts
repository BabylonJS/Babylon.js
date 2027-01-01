import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PointLight } from "core/Lights/pointLight";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import "core/Materials/colorCurves";
// Pre-load the shaders the materials import dynamically while creating their effects.
import "core/Shaders/background.fragment";
import "core/Shaders/background.vertex";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";

describe("Multiview fallbacks", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // A single-view program cannot draw into the two views of a multiview target, so no retry may drop MULTIVIEW.
    it.each([
        ["StandardMaterial", (target: Scene) => new StandardMaterial("mat", target)],
        ["BackgroundMaterial", (target: Scene) => new BackgroundMaterial("mat", target)],
    ])("%s keeps MULTIVIEW in every fallback", (_name, createMaterial: (target: Scene) => Material) => {
        const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
        // Only the view count of the camera's output target decides MULTIVIEW.
        camera.outputRenderTarget = { getViewCount: () => 2 } as unknown as RenderTargetTexture;
        new PointLight("light", new Vector3(0, 2, 0), scene);
        // Fog gives both materials a fallback of their own to compare with.
        scene.fogMode = Scene.FOGMODE_EXP;
        const mesh = CreateBox("mesh", {}, scene);
        mesh.material = createMaterial(scene);

        const addFallback = vi.spyOn(EffectFallbacks.prototype, "addFallback");
        mesh.material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        const names = addFallback.mock.calls.map(([, name]) => name);
        addFallback.mockRestore();

        expect(mesh.subMeshes[0].effect!.defines).toContain("#define MULTIVIEW");
        expect(names).toContain("FOG");
        expect(names).not.toContain("MULTIVIEW");
    });
});
