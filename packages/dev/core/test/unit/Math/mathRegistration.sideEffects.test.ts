import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The root entry point only exports the pure math modules, which do not register the math classes.
 * Node graphs look up the type of their serialized values by class name, so loading a graph has to register them.
 */
describe("Math classes registration when loading node graphs", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.resetModules();
    });

    async function isMathRegisteredAsync(): Promise<boolean> {
        const { GetClass } = await import("core/Misc/typeStore");
        return ["Vector2", "Vector3", "Vector4", "Matrix", "Color3", "Color4"].some((name) => !!GetClass(`BABYLON.${name}`));
    }

    it("keeps node material input values", async () => {
        // Cloning a material needs the color curves
        await import("core/Materials/colorCurves");
        const { NodeMaterial } = await import("core/Materials/Node/nodeMaterial");
        const { InputBlock } = await import("core/Materials/Node/Blocks/Input/inputBlock");
        const { NullEngine } = await import("core/Engines/nullEngine");
        const { Scene } = await import("core/scene");
        const { Matrix, Vector2, Vector3, Vector4 } = await import("core/Maths/math.vector.pure");
        const { Color3, Color4 } = await import("core/Maths/math.color.pure");

        const engine = new NullEngine();
        try {
            const scene = new Scene(engine);
            const material = new NodeMaterial("material", scene);
            const values = [new Vector2(1, 2), new Vector3(1, 2, 3), new Vector4(1, 2, 3, 4), Matrix.Translation(1, 2, 3), new Color3(1, 0.5, 0), new Color4(1, 0.5, 0, 0.25)];
            for (const value of values) {
                const block = new InputBlock(value.getClassName());
                block.value = value;
                material.attachedBlocks.push(block);
            }
            expect(await isMathRegisteredAsync()).toBe(false);

            for (const copy of [NodeMaterial.Parse(material.serialize(), scene), material.clone("clone")]) {
                const copiedValues = copy.getInputBlocks().map((block) => block.value);
                expect(copiedValues.map((value) => value?.getClassName())).toEqual(values.map((value) => value.getClassName()));
                expect(copiedValues.map((value) => value.asArray())).toEqual(values.map((value) => value.asArray()));
            }
        } finally {
            engine.dispose();
        }
    });

    it("keeps node geometry input and port values", async () => {
        const { NodeGeometry } = await import("core/Meshes/Node/nodeGeometry");
        const { BoxBlock } = await import("core/Meshes/Node/Blocks/Sources/boxBlock");
        const { GeometryOutputBlock } = await import("core/Meshes/Node/Blocks/geometryOutputBlock");
        const { GeometryInputBlock } = await import("core/Meshes/Node/Blocks/geometryInputBlock");
        const { GeometryTransformBlock } = await import("core/Meshes/Node/Blocks/geometryTransformBlock");
        const { Vector3 } = await import("core/Maths/math.vector.pure");

        const geometry = new NodeGeometry("geometry");
        const input = new GeometryInputBlock("input");
        input.value = new Vector3(1, 2, 3);
        const transform = new GeometryTransformBlock("transform");
        transform.translation.value = new Vector3(4, 5, 6);
        const box = new BoxBlock("box");
        box.geometry.connectTo(transform.value);
        input.output.connectTo(transform.scaling);
        geometry.outputBlock = new GeometryOutputBlock("output");
        transform.output.connectTo(geometry.outputBlock.geometry);
        geometry.build();
        expect(await isMathRegisteredAsync()).toBe(false);

        for (const copy of [NodeGeometry.Parse(geometry.serialize()), geometry.clone("clone")]) {
            expect((copy.getBlockByName("transform") as typeof transform).translation.value).toEqual(transform.translation.value);
            expect((copy.getBlockByName("input") as typeof input).value).toEqual(input.value);
        }
    });

    it("keeps node particle input and port values", async () => {
        const { NodeParticleSystemSet } = await import("core/Particles/Node/nodeParticleSystemSet");
        const { ParticleInputBlock } = await import("core/Particles/Node/Blocks/particleInputBlock");
        const { BoxShapeBlock } = await import("core/Particles/Node/Blocks/Emitters/boxShapeBlock");
        const { Vector3 } = await import("core/Maths/math.vector.pure");
        const { Color4 } = await import("core/Maths/math.color.pure");

        const set = new NodeParticleSystemSet("set");
        const input = new ParticleInputBlock("input");
        input.value = new Color4(1, 0.5, 0, 0.25);
        const shape = new BoxShapeBlock("shape");
        shape.direction1.value = new Vector3(4, 5, 6);
        set.attachedBlocks.push(shape, input);
        expect(await isMathRegisteredAsync()).toBe(false);

        for (const copy of [NodeParticleSystemSet.Parse(set.serialize()), set.clone("clone")]) {
            expect((copy.getBlockByName("shape") as typeof shape).direction1.value).toEqual(shape.direction1.value);
            expect((copy.getBlockByName("input") as typeof input).value).toEqual(input.value);
        }
    });
});
