import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { ThreeMfSerializer } from "serializers/3MF/3mfSerializer";
import { ThreeMfComponentsBuilder, ThreeMfMaterialBuilder, ThreeMfMeshBuilder, ThreeMfModelBuilder } from "serializers/3MF/core/model/3mf.builder";
import { type I3mfModel } from "serializers/3MF/core/model/3mf.interfaces";
import { XmlBuilder, XmlSerializer } from "serializers/3MF/core/xml";
import { StringXmlWriter } from "serializers/3MF/core/xml/xml.builder.string";

const Triangle = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: [0, 1, 2] };

function ToXml(model: I3mfModel): string {
    const writer = new StringXmlWriter();
    new XmlSerializer(new XmlBuilder(writer).dec("1.0", "UTF-8")).serialize(model);
    return writer.toString();
}

function GetIds(xml: string, pattern: RegExp): number[] {
    return Array.from(xml.matchAll(pattern), (match) => Number(match[1]));
}

describe("ThreeMfSerializer", () => {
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

    it("gives the objects positive ids", () => {
        const first = CreateBox("first", {}, scene);
        const second = CreateBox("second", {}, scene);
        const instance = first.createInstance("instance");

        const xml = ToXml(new ThreeMfSerializer({ exportInstances: true }).toDocument(first, second, instance)!.model);

        expect(GetIds(xml, /<object id="(\d+)"/g)).toEqual([1, 2]);
        expect(GetIds(xml, /<item objectid="(\d+)"/g)).toEqual([1, 2, 1]);
    });

    it("writes the metadata in metadata elements", () => {
        const xml = ToXml(new ThreeMfSerializer({ metadata: { Title: "Nuts & bolts" } }).toDocument(CreateBox("box", {}, scene))!.model);

        expect(xml).toContain('<metadata name="Title">Nuts &amp; bolts</metadata>');
    });
});

describe("ThreeMfModelBuilder", () => {
    it("writes the elements in the order of the format, whatever is set first", () => {
        const model = new ThreeMfModelBuilder()
            .withBuild(3)
            .withMesh(new ThreeMfMeshBuilder(2).withData(Triangle).withMaterial(1, 0))
            .withComponents(new ThreeMfComponentsBuilder(3).withComponent(2))
            .withMaterial(new ThreeMfMaterialBuilder(1).withColor("red", { r: 1, g: 0, b: 0, a: 1 }))
            .withMetaData("Title", "Triangle")
            .build();

        const elements = Array.from(ToXml(model).matchAll(/<(metadata|resources|basematerials|object|build)\b/g), (match) => match[1]);

        expect(elements).toEqual(["metadata", "resources", "basematerials", "object", "object", "build"]);
    });

    it("keeps the id of an object that gets a property", () => {
        const object = new ThreeMfMeshBuilder(2).withData(Triangle).withProperty(1, 4).build();

        expect(object).toMatchObject({ id: 2, pid: 1, pindex: 4 });
    });
});
