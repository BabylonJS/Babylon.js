import { describe, expect, it, vi } from "vitest";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { NullEngine } from "core/Engines/nullEngine";
import { Effect } from "core/Materials/effect";
import { ImageSourceBlock } from "core/Materials/Node/Blocks/Dual/imageSourceBlock";
import { TextureBlock } from "core/Materials/Node/Blocks/Dual/textureBlock";
import { FragCoordBlock } from "core/Materials/Node/Blocks/Fragment/fragCoordBlock";
import { FragmentOutputBlock } from "core/Materials/Node/Blocks/Fragment/fragmentOutputBlock";
import { InputBlock } from "core/Materials/Node/Blocks/Input/inputBlock";
import { ScaleBlock } from "core/Materials/Node/Blocks/scaleBlock";
import { TransformBlock } from "core/Materials/Node/Blocks/transformBlock";
import { VertexOutputBlock } from "core/Materials/Node/Blocks/Vertex/vertexOutputBlock";
import { NodeMaterialSystemValues } from "core/Materials/Node/Enums/nodeMaterialSystemValues";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { NodeMaterialBuildState } from "core/Materials/Node/nodeMaterialBuildState";
import { NodeMaterialBuildStateSharedData } from "core/Materials/Node/nodeMaterialBuildStateSharedData";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { ThinTexture } from "core/Materials/Textures/thinTexture";
import { Scene } from "core/scene";

describe("TextureBlock", () => {
    it.each([
        ["rgb, GLSL", ShaderLanguage.GLSL, "rgb", "toGammaSpace(rgb)"],
        ["rgb, WGSL", ShaderLanguage.WGSL, "rgb", "toGammaSpaceVec3(rgb)"],
        ["r, GLSL", ShaderLanguage.GLSL, "r", "toGammaSpace(r)"],
        ["r, WGSL", ShaderLanguage.WGSL, "r", "toGammaSpaceVec3(vec3f(r)).x"],
    ])("writes both conversions of a gamma space texture's color under their defines, which follow its image (%s)", (_, shaderLanguage, name, toGammaSpace) => {
        const state = new NodeMaterialBuildState();
        state.sharedData = new NodeMaterialBuildStateSharedData();
        state.sharedData.nodeMaterial = { shaderLanguage } as NodeMaterial;
        const block = new TextureBlock("texture");
        block.texture = { gammaSpace: true, getScene: () => null } as unknown as Texture;
        Object.assign(block, { _linearDefineName: "ISLINEAR", _gammaDefineName: "ISGAMMA" });
        const output = name === "rgb" ? block.rgb : block.r;
        output.associatedVariableName = name;

        block["_generateConversionCode"](state, output, name);

        // the image can become linear (Texture.replaceImage) without building the graph again. WGSL has no overloads: a 3-component
        // output and a float are converted with toGammaSpaceVec3
        const conversion = toGammaSpace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        expect(state.compilationString).toMatch(new RegExp(`#ifdef ISLINEAR\\s+${name} = ${conversion};\\s+#endif`));
        expect(state.compilationString).toMatch(new RegExp(`#ifdef ISGAMMA\\s+${name} = toLinearSpace\\w*\\(${name}\\);\\s+#endif`));
    });

    it("binds a default texture for missing texture resources on WebGPU", () => {
        let engine: AbstractEngine;
        const emptyTexture = { getEngine: () => engine };
        engine = {
            isWebGPU: true,
            emptyTexture,
        } as unknown as AbstractEngine;
        const setTexture = vi.fn();
        const effect = {
            getEngine: () => engine,
            setTexture,
            setFloat: vi.fn(),
            setMatrix: vi.fn(),
        } as unknown as Effect;
        const block = new TextureBlock("test");

        Object.assign(block, { _samplerName: "testTexture" });

        block.bind(effect);

        expect(setTexture).toHaveBeenCalledWith("testTexture", expect.any(ThinTexture));
        expect((setTexture.mock.calls[0][1] as ThinTexture).getInternalTexture()).toBe(emptyTexture);
    });

    it("does not bind a default texture for missing texture resources outside WebGPU", () => {
        const effect = {
            getEngine: () => ({ isWebGPU: false }),
            setTexture: vi.fn(),
            setFloat: vi.fn(),
            setMatrix: vi.fn(),
        } as unknown as Effect;
        const block = new TextureBlock("test");

        Object.assign(block, { _samplerName: "testTexture" });

        block.bind(effect);

        expect(effect.setTexture).not.toHaveBeenCalled();
    });

    it("binds a default texture for missing image source resources on WebGPU", () => {
        let engine: AbstractEngine;
        const emptyTexture = { getEngine: () => engine };
        engine = {
            isWebGPU: true,
            emptyTexture,
        } as unknown as AbstractEngine;
        const setTexture = vi.fn();
        const effect = {
            getEngine: () => engine,
            setTexture,
        } as unknown as Effect;
        const block = new ImageSourceBlock("test");

        Object.assign(block, { _samplerName: "testTexture" });

        block.bind(effect, {} as NodeMaterial);

        expect(setTexture).toHaveBeenCalledWith("testTexture", expect.any(ThinTexture));
        expect((setTexture.mock.calls[0][1] as ThinTexture).getInternalTexture()).toBe(emptyTexture);
    });

    it("binds the image source texture dimensions to its WebGL1 uniform", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);

        try {
            const block = new ImageSourceBlock("image");
            block.texture = RawTexture.CreateRGBATexture(new Uint8Array(256 * 128 * 4), 256, 128, scene, false);
            Object.assign(block, { _samplerName: "imageSampler", _dimensionsUniformName: "textureDimensions" });

            const effect = new Effect({ vertexSource: "void main() {}", fragmentSource: "void main() {}" }, [], ["textureDimensions"], ["imageSampler"], engine);
            const setFloat2 = vi.spyOn(effect, "setFloat2").mockReturnValue(effect);

            block.bind(effect, new NodeMaterial("material", scene));

            expect(setFloat2).toHaveBeenCalledExactlyOnceWith("textureDimensions", 256, 128);
        } finally {
            scene.dispose();
            engine.dispose();
        }
    });

    it("binds what its last build wrote in the shaders, without walking the graph at each draw", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const material = new NodeMaterial("material", scene);
        // the build ends once the blocks have loaded their shader code
        const buildAsync = async () =>
            await new Promise<void>((resolve) => {
                material.onBuildObservable.addOnce(() => resolve());
                material.build();
            });
        const position = new InputBlock("position").setAsAttribute("position");
        const viewProjection = new InputBlock("viewProjection").setAsSystemValue(NodeMaterialSystemValues.ViewProjection);
        const clipPosition = new TransformBlock("clipPosition");
        position.output.connectTo(clipPosition.vector);
        viewProjection.output.connectTo(clipPosition.transform);
        const vertexOutput = new VertexOutputBlock("vertexOutput");
        clipPosition.output.connectTo(vertexOutput.vector);

        // the uv go through blocks of no particular shader
        const uv = new InputBlock("uv").setAsAttribute("uv");
        const scale = new InputBlock("scale");
        scale.value = 2;
        const scaled = new ScaleBlock("scaled");
        uv.output.connectTo(scaled.input);
        scale.output.connectTo(scaled.factor);
        const block = new TextureBlock("texture");
        block.texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        scaled.output.connectTo(block.uv);
        const fragmentOutput = new FragmentOutputBlock("fragmentOutput");
        block.rgb.connectTo(fragmentOutput.rgb);
        material.addOutputNode(vertexOutput);
        material.addOutputNode(fragmentOutput);
        await buildAsync();

        const effect = { getEngine: () => engine, setTexture: vi.fn(), setFloat: vi.fn(), setMatrix: vi.fn() };
        const walk = vi.spyOn(block as any, "_isTiedToFragment");
        block.bind(effect as unknown as Effect);
        expect(effect.setTexture).toHaveBeenCalledTimes(1);
        expect(effect.setMatrix).toHaveBeenCalledTimes(1);
        expect(effect.setFloat).toHaveBeenCalledTimes(1);
        expect(walk).not.toHaveBeenCalled();

        // uv of the fragment shader only: the shaders have no matrix nor level once they are built again, and still do until then
        const fragCoord = new FragCoordBlock("fragCoord");
        uv.output.disconnectFrom(scaled.input);
        fragCoord.xy.connectTo(scaled.input);
        block.bind(effect as unknown as Effect);
        expect(effect.setMatrix).toHaveBeenCalledTimes(2);

        await buildAsync();
        block.bind(effect as unknown as Effect);
        expect(effect.setTexture).toHaveBeenCalledTimes(3);
        expect(effect.setMatrix).toHaveBeenCalledTimes(2);
        expect(effect.setFloat).toHaveBeenCalledTimes(2);

        // and back
        fragCoord.xy.disconnectFrom(scaled.input);
        uv.output.connectTo(scaled.input);
        await buildAsync();
        block.bind(effect as unknown as Effect);
        expect(effect.setMatrix).toHaveBeenCalledTimes(3);

        scene.dispose();
        engine.dispose();
    });
});
