import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Constants } from "core/Engines/constants";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import * as Blocks from "core/Materials/Node/Blocks";
import * as Enums from "core/Materials/Node/Enums";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { type NodeMaterialBlock } from "core/Materials/Node/nodeMaterialBlock";
import { Scene } from "core/scene";
import "core/Materials/colorCurves";

const Defaults: Record<string, Record<string, unknown>> = {
    pbr: { directIntensity: 1, environmentIntensity: 1, specularIntensity: 1, baseDiffuseModel: Constants.MATERIAL_DIFFUSE_MODEL_E_OREN_NAYAR },
    subSurface: { applyAlbedoAfterSubSurface: false },
    ambientOcclusion: { radius: 0.0001, area: 0.0075, fallOff: 0.000001 },
};

const Changed: typeof Defaults = {
    pbr: { directIntensity: 0.5, environmentIntensity: 0.25, specularIntensity: 0, baseDiffuseModel: Constants.MATERIAL_DIFFUSE_MODEL_LEGACY },
    subSurface: { applyAlbedoAfterSubSurface: true },
    ambientOcclusion: { radius: 0.002, area: 0.5, fallOff: 0 },
};

describe("Node material block properties", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        engine.dispose();
    });

    /** Builds a PBR material that has a sub surface block and uses an ambient occlusion block. */
    async function createMaterial(properties: typeof Defaults = {}) {
        const material = new NodeMaterial("material", scene);

        const position = new Blocks.InputBlock("position");
        position.setAsAttribute("position");
        const normal = new Blocks.InputBlock("normal");
        normal.setAsAttribute("normal");
        const world = new Blocks.InputBlock("world");
        world.setAsSystemValue(Enums.NodeMaterialSystemValues.World);
        const viewProjection = new Blocks.InputBlock("viewProjection");
        viewProjection.setAsSystemValue(Enums.NodeMaterialSystemValues.ViewProjection);
        const screenSize = new Blocks.ScreenSizeBlock("screenSize");

        const worldPosition = new Blocks.TransformBlock("worldPosition");
        position.output.connectTo(worldPosition.vector);
        world.output.connectTo(worldPosition.transform);
        const clipPosition = new Blocks.TransformBlock("clipPosition");
        worldPosition.output.connectTo(clipPosition.vector);
        viewProjection.output.connectTo(clipPosition.transform);
        const worldNormal = new Blocks.TransformBlock("worldNormal");
        normal.output.connectTo(worldNormal.vector);
        world.output.connectTo(worldNormal.transform);
        const vertexOutput = new Blocks.VertexOutputBlock("vertexOutput");
        clipPosition.output.connectTo(vertexOutput.vector);

        const depthTexture = new Blocks.ImageSourceBlock("depthTexture");
        const ambientOcclusion = new Blocks.AmbientOcclusionBlock("ambientOcclusion");
        depthTexture.source.connectTo(ambientOcclusion.source);
        screenSize.xy.connectTo(ambientOcclusion.screenSize);

        const one = new Blocks.InputBlock("one", Enums.NodeMaterialBlockTargets.Fragment, Enums.NodeMaterialBlockConnectionPointTypes.Float);
        one.value = 1;
        const subSurface = new Blocks.SubSurfaceBlock("subSurface");
        one.output.connectTo(subSurface.translucencyIntensity);

        const pbr = new Blocks.PBRMetallicRoughnessBlock("pbr");
        worldPosition.output.connectTo(pbr.worldPosition);
        worldNormal.output.connectTo(pbr.worldNormal);
        one.output.connectTo(pbr.metallic);
        one.output.connectTo(pbr.roughness);
        ambientOcclusion.occlusion.connectTo(pbr.ambientOcc);
        subSurface.subsurface.connectTo(pbr.subsurface);

        const fragmentOutput = new Blocks.FragmentOutputBlock("fragmentOutput");
        pbr.lighting.connectTo(fragmentOutput.rgb);

        for (const block of [pbr, subSurface, ambientOcclusion]) {
            Object.assign(block, properties[block.name]);
        }

        material.addOutputNode(vertexOutput);
        material.addOutputNode(fragmentOutput);

        await new Promise<void>((resolve, reject) => {
            material.onBuildObservable.addOnce(() => resolve());
            material.onBuildErrorObservable.addOnce((error) => reject(new Error(error)));
            material.build();
        });

        return material;
    }

    function read(getBlock: (name: string) => NodeMaterialBlock) {
        const values: typeof Defaults = {};
        for (const name in Defaults) {
            const block = getBlock(name) as unknown as Record<string, unknown>;
            values[name] = Object.fromEntries(Object.keys(Defaults[name]).map((key) => [key, block[key]]));
        }
        return values;
    }

    const Copies: [string, (material: NodeMaterial) => (name: string) => NodeMaterialBlock][] = [
        [
            "saving and loading the material",
            (material) => {
                const loaded = NodeMaterial.Parse(JSON.parse(JSON.stringify(material.serialize())), scene);
                return (name) => loaded.getBlockByName(name)!;
            },
        ],
        [
            "cloning the material",
            (material) => {
                const clone = material.clone("clone");
                return (name) => clone.getBlockByName(name)!;
            },
        ],
        ["cloning the blocks", (material) => (name) => material.getBlockByName(name)!.clone(scene)!],
        [
            "running the generated code",
            (material) => {
                const code = material.generateCode() + "return nodeMaterial;";
                const generated: NodeMaterial = new Function("BABYLON", code)({ ...Blocks, ...Enums, NodeMaterial });
                return (name) => generated.getBlockByName(name)!;
            },
        ],
    ];

    it.each(Copies)("are kept when %s", async (_, copy) => {
        expect(read(copy(await createMaterial(Changed)))).toEqual(Changed);
        expect(read(copy(await createMaterial()))).toEqual(Defaults);
    });

    it("have their default values when they are missing from older data", async () => {
        const data = (await createMaterial(Changed)).serialize();
        for (const block of data.blocks) {
            for (const key in Defaults[block.name]) {
                delete block[key];
            }
        }

        const loaded = NodeMaterial.Parse(data, scene);
        expect(read((name) => loaded.getBlockByName(name)!)).toEqual(Defaults);
    });

    it("are written as floats in the GLSL code of the ambient occlusion", async () => {
        const shaders = (await createMaterial({ ambientOcclusion: { radius: 1, area: 2, fallOff: 0 } })).compiledShaders;

        expect(shaders).toContain("normalFromDepth(depth, uv, 1.0 )");
        expect(shaders).toContain("float radiusDepth = 1.0 / depth;");
        expect(shaders).toContain("step(0.0, difference) * (1.0 - smoothstep(0.0, 2.0, difference))");
    });

    it.each([
        [0, "0.0"],
        [-2, "-2.0"],
        ["3", "3.0"],
        ["0.002", "0.002"],
        [1e21, "1e+21"],
        [1e-7, "1e-7"],
    ])("only get a decimal part in the GLSL code of the ambient occlusion when they are whole numbers (%j)", async (value, literal) => {
        const shaders = (await createMaterial({ ambientOcclusion: { radius: value, area: value, fallOff: value } })).compiledShaders;

        expect(shaders).toContain(`normalFromDepth(depth, uv, ${literal} )`);
        expect(shaders).toContain(`float radiusDepth = ${literal} / depth;`);
        expect(shaders).toContain(`step(${literal}, difference) * (1.0 - smoothstep(${literal}, ${literal}, difference))`);
    });
});
