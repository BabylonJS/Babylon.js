import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { VertexBuffer } from "core/Meshes/buffer";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { Scene } from "core/scene";
// Loaded up front so the effects the layer creates do not import them after the test ends.
import "core/Shaders/glowMapGeneration.vertex";
import "core/Shaders/glowMapGeneration.fragment";

describe("Effect layer vertex alpha", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // The defines of the glow map of a plane with vertex alpha drawn with the material.
    const glowDefines = (material: Material) => {
        const mesh = CreatePlane("plane", {}, scene);
        mesh.setVerticesData(VertexBuffer.ColorKind, new Array(4).fill([1, 1, 1, 0.5]).flat());
        mesh.hasVertexAlpha = true;
        mesh.material = material;
        const glow = new ThinGlowLayer("glow", scene);
        const createEffect = vi.spyOn(engine, "createEffect");
        glow._isSubMeshReady(mesh.subMeshes[0], false, null);
        expect(createEffect).toHaveBeenCalled();
        return createEffect.mock.calls[createEffect.mock.calls.length - 1][4] as string;
    };

    const openPBR = (transparencyMode: number | null) => {
        const material = new OpenPBRMaterial("openpbr", scene);
        material.transparencyMode = transparencyMode;
        return material;
    };

    it.each([
        // Its getter reads an unset mode as opaque, but the mesh blends with its vertex alpha.
        ["an OpenPBR material without a transparency mode", () => openPBR(null), true],
        ["an OpenPBR material in the alpha blend mode", () => openPBR(Material.MATERIAL_ALPHABLEND), true],
        ["an OpenPBR material in the opaque mode", () => openPBR(Material.MATERIAL_OPAQUE), false],
        ["a StandardMaterial without a transparency mode", () => new StandardMaterial("standard", scene), true],
    ])("glows with the vertex alpha of %s only if its transparency mode is not opaque", (_name, createMaterial, expected) => {
        expect(glowDefines(createMaterial()).includes("#define VERTEXALPHA")).toBe(expected);
    });
});
