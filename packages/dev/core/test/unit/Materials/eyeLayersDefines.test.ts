import { describe, expect, it, vi } from "vitest";

import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { BindIBLSamplers, PrepareDefinesForEyeLayers, PrepareDefinesForReflectionEyeLayers } from "core/Materials/materialHelper.functions";
import { type Effect } from "core/Materials/effect";
import { type Scene } from "core/scene";
import { type UniformBuffer } from "core/Materials/uniformBuffer";

// The defines of the eye layers are prepared, and the reflection sampler bound, for each draw of every material: a single view (no multiview,
// the defines of the layers off) must check its defines and nothing else, with no work done for the layers.

type Defines = Record<string, unknown> & { markAsUnprocessed: () => void };

// defines recording the names read, holding the values given
function RecordingDefines(values: Record<string, boolean>): { defines: Defines; read: Set<string>; markAsUnprocessed: ReturnType<typeof vi.fn> } {
    const read = new Set<string>();
    const markAsUnprocessed = vi.fn();
    const target: Defines = { ...values, markAsUnprocessed };
    const defines = new Proxy(target, {
        get(object, name) {
            if (typeof name === "string" && name !== "markAsUnprocessed") {
                read.add(name);
            }
            return object[name as string];
        },
    });
    return { defines, read, markAsUnprocessed };
}

// a texture or an effect that may not be used at all
const Untouchable = <T extends object>(): T =>
    new Proxy({} as T, {
        get(_object, name) {
            throw new Error(`read ${String(name)}`);
        },
    });

// a 2D reflection texture sampled in projection mode, as a mirror is: the case the layers are prepared for
const MirrorDefines = { REFLECTION: true, REFLECTIONMAP_3D: false, REFLECTIONMAP_PROJECTION: true };

describe("Eye layers on a single view (prepared for each draw)", () => {
    const cases: { name: string; prepare: (texture: BaseTexture, defines: Defines) => void; define: string; highp: string }[] = [
        {
            name: "reflection",
            prepare: (texture, defines) => PrepareDefinesForReflectionEyeLayers(texture, defines),
            define: "REFLECTIONMAP_EYE_LAYERS",
            highp: "REFLECTIONMAP_EYE_LAYERS_HIGHP",
        },
        {
            name: "refraction",
            prepare: (texture, defines) => PrepareDefinesForEyeLayers(texture, defines, "REFRACTIONMAP_EYE_LAYERS", "REFRACTIONMAP_EYE_LAYERS_HIGHP", true),
            define: "REFRACTIONMAP_EYE_LAYERS",
            highp: "REFRACTIONMAP_EYE_LAYERS_HIGHP",
        },
    ];

    for (const { name, prepare, define, highp } of cases) {
        it(`reads only MULTIVIEW and the layers define, and leaves the defines alone: ${name}`, () => {
            const { defines, read, markAsUnprocessed } = RecordingDefines({ ...MirrorDefines, MULTIVIEW: false, [define]: false, [highp]: false });
            prepare(Untouchable<BaseTexture>(), defines);
            expect([...read].sort()).toEqual(["MULTIVIEW", define].sort());
            expect(markAsUnprocessed).not.toHaveBeenCalled();
        });

        it(`turns the layers off when the camera stops rendering both eyes at once: ${name}`, () => {
            const { defines, markAsUnprocessed } = RecordingDefines({ ...MirrorDefines, MULTIVIEW: false, [define]: true, [highp]: true });
            prepare(Untouchable<BaseTexture>(), defines);
            expect(defines[define]).toBe(false);
            expect(defines[highp]).toBe(false);
            expect(markAsUnprocessed).toHaveBeenCalledTimes(1);
        });

        it(`samples the layers of a texture rendering them in multiview: ${name}`, () => {
            const layers = { getInternalTexture: () => ({ type: 0 }) };
            const texture = { isRenderTarget: true, isCube: false, _eyeLayersTexture: layers } as unknown as BaseTexture;
            const { defines, markAsUnprocessed } = RecordingDefines({ ...MirrorDefines, MULTIVIEW: true, [define]: false, [highp]: false });
            prepare(texture, defines);
            expect(defines[define]).toBe(true);
            expect(defines[highp]).toBe(false);
            expect(markAsUnprocessed).toHaveBeenCalledTimes(1);
        });
    }

    it("binds the reflection texture of a single view without looking at the effect", () => {
        const reflection = { irradianceTexture: null } as unknown as BaseTexture;
        const setTexture = vi.fn();
        const ubo = { setTexture } as unknown as UniformBuffer;
        const { defines, read } = RecordingDefines({ LODBASEDMICROSFURACE: true, MULTIVIEW: false, REFLECTIONMAP_EYE_LAYERS: false });
        BindIBLSamplers({ iblCdfGenerator: null } as unknown as Scene, defines, ubo, reflection, false, Untouchable<Effect>());
        expect(setTexture).toHaveBeenCalledWith("reflectionSampler", reflection);
        expect(read.has("REFLECTIONMAP_EYE_LAYERS_HIGHP")).toBe(false);
    });
});
