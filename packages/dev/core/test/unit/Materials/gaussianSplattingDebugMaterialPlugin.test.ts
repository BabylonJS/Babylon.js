import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { GaussianSplattingDebugMaterialPlugin } from "core/Materials/GaussianSplatting/gaussianSplattingDebugMaterialPlugin";
import { Scene } from "core/scene";

describe("GaussianSplattingDebugMaterialPlugin opacity scale tracking", () => {
    let engine: NullEngine;
    let scene: Scene;
    let plugin: GaussianSplattingDebugMaterialPlugin;
    let mesh: { isCompound: boolean; opacityScale: number; getPartOpacityScale: (i: number) => number };
    const asMesh = () => mesh as any;

    beforeEach(() => {
        engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        scene = new Scene(engine);
        plugin = new GaussianSplattingDebugMaterialPlugin(new GaussianSplattingMaterial("debug", scene));
        plugin.partCount = 1;
        mesh = { isCompound: false, opacityScale: 1, getPartOpacityScale: () => 1 };
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const bind = () => {
        const effect = { setTexture: vi.fn(), setFloat: vi.fn(), setVector3: vi.fn() };
        plugin.bindForSubMesh({} as any, scene, engine, { effect, getMesh: () => ({ material: null, reservedDataStore: { _gaussianSplattingSourceMesh: asMesh() } }) } as any);
    };

    it("does not rebuild the LUT when the scale animates without an opacity filter", () => {
        plugin.clippingBox = { min: new Vector3(-1, -1, -1), max: new Vector3(1, 1, 1) };
        const update = vi.spyOn(plugin as any, "_updateOrCreateTexture");
        bind();
        expect(update).toHaveBeenCalledTimes(1);
        const resolved = plugin.getResolvedPartData(1, engine, asMesh());

        for (const scale of [0.5, 2, 0]) {
            mesh.opacityScale = scale;
            bind();
            expect(plugin.getResolvedPartData(1, engine, asMesh())).toBe(resolved);
        }
        expect(update).toHaveBeenCalledTimes(1);
    });

    it("rebuilds the LUT when the scale changes with a global or per-part opacity filter", () => {
        plugin.opacityCulling = { min: 0.2, max: 0.8 };
        mesh.opacityScale = 2;
        let resolved = plugin.getResolvedPartData(1, engine, asMesh());
        expect(resolved.data[resolved.maxPartCount * 4 + 2]).toBeCloseTo(0.1);

        mesh.opacityScale = 4;
        const next = plugin.getResolvedPartData(1, engine, asMesh());
        expect(next).not.toBe(resolved);
        expect(next.data[next.maxPartCount * 4 + 2]).toBeCloseTo(0.05);

        // Dynamic filter change: dropping the filter stops tracking, then per-part filter resumes it.
        plugin.opacityCulling = null;
        resolved = plugin.getResolvedPartData(1, engine, asMesh());
        mesh.opacityScale = 8;
        expect(plugin.getResolvedPartData(1, engine, asMesh())).toBe(resolved);

        plugin.setPartOptions(0, { opacityCulling: { min: 0.4, max: 0.8 } });
        const filtered = plugin.getResolvedPartData(1, engine, asMesh());
        expect(filtered).not.toBe(resolved);
        expect(filtered.data[filtered.maxPartCount * 4 + 2]).toBeCloseTo(0.05);
        mesh.opacityScale = 2;
        const rescaled = plugin.getResolvedPartData(1, engine, asMesh());
        expect(rescaled).not.toBe(filtered);
        expect(rescaled.data[rescaled.maxPartCount * 4 + 2]).toBeCloseTo(0.2);
    });

    it("tracks only the filtered row of a compound mesh", () => {
        const scales = [1, 1];
        mesh.isCompound = true;
        mesh.getPartOpacityScale = (i: number) => scales[i];
        plugin.partCount = 2;
        plugin.setPartOptions(0, { opacityCulling: { min: 0.2, max: 0.8 } });
        const resolved = plugin.getResolvedPartData(2, engine, asMesh());
        const minOpacity = (r: typeof resolved, part: number) => r.data[(r.maxPartCount + part) * 4 + 2];
        expect(minOpacity(resolved, 0)).toBeCloseTo(0.2);

        scales[1] = 3;
        expect(plugin.getResolvedPartData(2, engine, asMesh())).toBe(resolved);

        scales[0] = 4;
        const rebuilt = plugin.getResolvedPartData(2, engine, asMesh());
        expect(rebuilt).not.toBe(resolved);
        expect(minOpacity(rebuilt, 0)).toBeCloseTo(0.05);
        // The unfiltered part stays unbounded.
        expect(minOpacity(rebuilt, 1)).toBe(-1e9);
    });
});
