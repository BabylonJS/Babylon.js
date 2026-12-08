/**
 * Tests that a texture processor operation whose render fails disposes the texture it made, once, since the caller
 * never receives it. ProceduralTexture is mocked so that its render can be made to fail.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ExtractChannelAsync, TextureChannel, ThinWalledScatterWeightsAsync, type ITextureProcessOperand } from "core/Materials/Textures/textureProcessor";

const _state = vi.hoisted(() => ({
    textures: [] as { name: string; disposeCount: number }[],
    /** The name of the texture whose render fails */
    failingName: "",
}));

function _makeFakePTClass() {
    return class FakeProceduralTexture {
        name: string;
        defines = "";
        refreshRate = 1;
        coordinatesIndex = 0;
        wrapU = 1;
        wrapV = 1;
        disposeCount = 0;

        constructor(name: string) {
            this.name = name;
            _state.textures.push(this);
        }
        executeWhenReady(func: () => void) {
            func();
        }
        render() {
            if (this.name === _state.failingName) {
                throw new Error("Forced render failure");
            }
        }
        dispose() {
            this.disposeCount++;
        }
        setTexture() {}
        setColor4() {}
        setMatrix() {}
        setFloat() {}
    };
}

vi.mock("core/Materials/Textures/Procedurals/proceduralTexture", () => ({ ProceduralTexture: _makeFakePTClass() }));
vi.mock("core/Materials/Textures/Procedurals/proceduralTexture.pure", () => ({ ProceduralTexture: _makeFakePTClass() }));

const scene = { getEngine: () => ({ isWebGPU: false, getCaps: () => ({}) }) } as any;

function makeFakeTexture(): ITextureProcessOperand["texture"] {
    const matrix = { isIdentity: () => true, equals: () => true };
    return {
        getSize: () => ({ width: 4, height: 4 }),
        getTextureMatrix: () => matrix,
        coordinatesIndex: 0,
        wrapU: 1,
        wrapV: 1,
    } as unknown as ITextureProcessOperand["texture"];
}

describe("TextureProcessor render failure", () => {
    beforeEach(() => {
        _state.textures.length = 0;
        _state.failingName = "";
    });

    it("disposes the texture of an operation whose render fails", async () => {
        _state.failingName = "extracted";

        await expect(ExtractChannelAsync("extracted", { texture: makeFakeTexture() }, TextureChannel.R, scene)).rejects.toThrow("Forced render failure");

        expect(_state.textures.map((texture) => [texture.name, texture.disposeCount])).toEqual([["extracted", 1]]);
    });

    it("disposes each thin-walled weight once when the second pass fails", async () => {
        _state.failingName = "weights_subWeight";

        await expect(ThinWalledScatterWeightsAsync("weights", { texture: makeFakeTexture() }, { texture: makeFakeTexture() }, scene)).rejects.toThrow("Forced render failure");

        expect(_state.textures.map((texture) => [texture.name, texture.disposeCount])).toEqual([
            ["weights_transWeight", 1],
            ["weights_subWeight", 1],
        ]);
    });
});
