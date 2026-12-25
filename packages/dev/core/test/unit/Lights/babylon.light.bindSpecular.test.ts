import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { DirectionalLight } from "core/Lights/directionalLight";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { Light } from "core/Lights/light";
import { PointLight } from "core/Lights/pointLight";
import { SpotLight } from "core/Lights/spotLight";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { type Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { type MaterialDefines } from "core/Materials/materialDefines";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Color3 } from "core/Maths/math.color";
import { type IColor3Like } from "core/Maths/math.like";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { lightFragmentDeclaration } from "core/Shaders/ShadersInclude/lightFragmentDeclaration";

// A material binds a light with its specular color when it uses it (SPECULARTERM), and the binds of a light can switch between
// the two during a render. The PBR materials read the light's radius from its specular data either way.
describe("Light uniform buffer updates", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    /**
     * Records the values uploaded to a light's uniform buffer, with the light's own transferToEffect.
     * @param useUbo whether the light's data is in a uniform buffer
     * @param light the light
     * @returns the light, the updates of the buffer, and the last value uploaded to a uniform
     */
    const createLight = <T extends Light>(useUbo: boolean, light: T) => {
        const uniformBuffer = light._uniformBuffer;
        vi.spyOn(uniformBuffer, "useUbo", "get").mockReturnValue(useUbo);
        vi.spyOn(uniformBuffer, "bindToEffect").mockImplementation(() => {});
        vi.spyOn(uniformBuffer, "bindUniformBuffer").mockImplementation(() => {});
        vi.spyOn(light as Light, "transferTexturesToEffect").mockImplementation(() => light);
        const update = vi.spyOn(uniformBuffer, "update").mockImplementation(() => {});
        // The values uploaded, by uniform, copied as the light reuses the colors and vectors it uploads
        const uploaded: Record<string, number[][]> = {};
        const record = (name: string, values: number[]) => (uploaded[name] ??= []).push(values);
        vi.spyOn(uniformBuffer, "updateFloat4").mockImplementation((name, x, y, z, w) => record(name, [x, y, z, w]));
        vi.spyOn(uniformBuffer, "updateColor3").mockImplementation((name, color: IColor3Like) => record(name, [color.r, color.g, color.b]));
        vi.spyOn(uniformBuffer, "updateColor4").mockImplementation((name, color: IColor3Like, alpha) => record(name, [color.r, color.g, color.b, alpha]));
        const lastUploaded = (uniform: string) => uploaded[uniform]?.at(-1);
        return { light, update, lastUploaded };
    };

    const effect = {} as Effect;
    const hemisphericLight = () => new HemisphericLight("light", new Vector3(0, 1, 0), scene);

    it("updates a uniform buffer once per render while the binds keep using the specular color, or not", () => {
        const { light, update } = createLight(true, hemisphericLight());
        for (let bind = 0; bind < 3; bind++) {
            light._bindLight(0, scene, effect, true);
        }
        expect(update).toHaveBeenCalledTimes(1);
        scene.incrementRenderId();
        for (let bind = 0; bind < 3; bind++) {
            light._bindLight(0, scene, effect, false);
        }
        expect(update).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])("uploads the data of the light's own type changed during the render when the next bind uses the specular color: %s", (nextUsesSpecular) => {
        const { light, lastUploaded } = createLight(true, hemisphericLight());
        light._bindLight(0, scene, effect, !nextUsesSpecular);
        // As a rendering group callback, between a group that binds the light with its specular color and one that doesn't, or
        // the other way round: what HemisphericLight.transferToEffect uploads, and not the data of every light.
        light.direction.set(0, 0, 1);
        light.groundColor.set(0.5, 0.25, 0);
        light._bindLight(0, scene, effect, nextUsesSpecular);
        expect(lastUploaded("vLightData")).toEqual([0, 0, 1, 0]);
        expect(lastUploaded("vLightGround")).toEqual([0.5, 0.25, 0]);
    });

    it.each([true, false])("uploads the light's intensity and radius changed during the render when the next bind uses the specular color: %s", (nextUsesSpecular) => {
        const { light, lastUploaded } = createLight(true, hemisphericLight());
        light._bindLight(0, scene, effect, !nextUsesSpecular);
        light.intensity = 2;
        light.radius = 0.5;
        light._bindLight(0, scene, effect, nextUsesSpecular);
        expect(lastUploaded("vLightDiffuse")).toEqual([2, 2, 2, Number.MAX_VALUE]);
        expect(lastUploaded("vLightGround")).toEqual([0, 0, 0]);
        // The PBR materials read the radius whether or not they use the specular color.
        expect(lastUploaded("vLightSpecular")).toEqual([2, 2, 2, 0.5]);
    });

    /**
     * Creates a box for each material and waits for their shaders.
     * @param materials the materials
     * @returns a function that draws the box of a material, as a render does
     */
    const createDraws = async (materials: Material[]) => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        scene.updateTransformMatrix(true);
        const meshes = materials.map((material) => {
            const mesh = CreateBox(material.name, {}, scene);
            mesh.material = material;
            return mesh;
        });
        // The shaders load asynchronously.
        await vi.waitFor(() => {
            for (const mesh of meshes) {
                expect(mesh.material!.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(true);
            }
        });
        return (material: number) => {
            const mesh = meshes[material];
            mesh.material!.bindForSubMesh(mesh.getWorldMatrix(), mesh, mesh.subMeshes[0]);
        };
    };

    it.each([
        ["OpenPBRMaterial and PBRMaterial", () => new PBRMaterial("pbr", scene), [0, 0, 0], 1],
        ["OpenPBRMaterial and StandardMaterial", () => new StandardMaterial("standard", scene), [0, 0, 0], 1],
        // The positive control: BackgroundMaterial binds a light without its specular color whatever it is, and OpenPBR with it
        // under a white specular light, so each of the four switches transfers the light data again, as on master.
        ["OpenPBRMaterial and BackgroundMaterial", () => new BackgroundMaterial("background", scene), [1, 1, 1], 5],
    ] as const)("transfers an unchanged light again only on a switch of the specular color use, alternating %s", async (_, createOtherMaterial, specular, transfers) => {
        const { light } = createLight(true, hemisphericLight());
        // The materials drop SPECULARTERM under a black specular light.
        light.specular = Color3.FromArray(specular);
        const bindLight = vi.spyOn(light, "_bindLight");
        const transferToEffect = vi.spyOn(light, "transferToEffect");
        const draw = await createDraws([new OpenPBRMaterial("openpbr", scene), createOtherMaterial()]);
        expect(transferToEffect).not.toHaveBeenCalled();
        // The draws of a render, alternating the two materials, as rendering groups or a sorted transparent pass do.
        for (let index = 0; index < 5; index++) {
            draw(index % 2);
        }
        expect(bindLight).toHaveBeenCalledTimes(5);
        expect(transferToEffect).toHaveBeenCalledTimes(transfers);
    });

    it.each([
        ["with a uniform buffer", true],
        // Without one, every bind writes the light data to the effect, so each PBR draw must write the radius itself.
        ["without a uniform buffer", false],
    ] as const)(
        "transfers a black specular spot light once per render for alternating StandardMaterial and PBRMaterial draws, with the radius PBR reads, %s",
        async (_, useUbo) => {
            const { light, lastUploaded } = createLight(useUbo, new SpotLight("spot", new Vector3(0, 2, 0), new Vector3(0, -1, 0), Math.PI / 2, 1, scene));
            // Both materials drop SPECULARTERM. PBRMaterial still reads the radius from the specular data.
            light.specular = new Color3(0, 0, 0);
            light.radius = 0.5;
            const bindLight = vi.spyOn(light, "_bindLight");
            const transferToEffect = vi.spyOn(light, "transferToEffect");
            const draw = await createDraws([new StandardMaterial("standard", scene), new PBRMaterial("pbr", scene)]);
            // The radius the light's specular data holds for each PBR draw. A StandardMaterial draw starts the render.
            const pbrRadii: (number | undefined)[] = [];
            const drawAll = (materials: number[]) => {
                for (const material of materials) {
                    draw(material);
                    if (material === 1) {
                        pbrRadii.push(lastUploaded("vLightSpecular")?.[3]);
                    }
                }
            };
            const expectTransfers = (withUbo: number) => expect(transferToEffect).toHaveBeenCalledTimes(useUbo ? withUbo : bindLight.mock.calls.length);

            drawAll([0, 1, 0, 1, 0]);
            expect(bindLight).toHaveBeenCalledTimes(5);
            expectTransfers(1);
            expect(pbrRadii).toEqual([0.5, 0.5]);

            // As a rendering group callback between the draws, changing the radius: the next draw, StandardMaterial's, writes it.
            light.radius = 0.25;
            drawAll([0, 1]);
            expectTransfers(2);
            expect(pbrRadii).toEqual([0.5, 0.5, 0.25]);

            // The next render writes the data once, whichever material draws first.
            scene.incrementRenderId();
            light.radius = 1;
            drawAll([1, 0, 1, 0]);
            expect(bindLight).toHaveBeenCalledTimes(11);
            expectTransfers(3);
            expect(pbrRadii).toEqual([0.5, 0.5, 0.25, 1, 1]);
        }
    );

    it("uploads a light's intensity changed between an OpenPBRMaterial draw and a PBRMaterial draw of a render", async () => {
        const { light, lastUploaded } = createLight(true, hemisphericLight());
        light.specular = new Color3(0, 0, 0);
        const bindLight = vi.spyOn(light, "_bindLight");
        const transferToEffect = vi.spyOn(light, "transferToEffect");
        const draw = await createDraws([new OpenPBRMaterial("openpbr", scene), new PBRMaterial("pbr", scene)]);
        draw(0);
        expect(transferToEffect).toHaveBeenCalledTimes(1);
        expect(lastUploaded("vLightDiffuse")).toEqual([1, 1, 1, Number.MAX_VALUE]);
        // As a rendering group callback between an OpenPBR group and a PBR group, changing only the intensity.
        light.intensity = 2;
        draw(1);
        expect(transferToEffect).toHaveBeenCalledTimes(2);
        expect(lastUploaded("vLightDiffuse")).toEqual([2, 2, 2, Number.MAX_VALUE]);
        // Setting the same intensity again, or another one and back before the next draw, keeps the data of the render.
        light.intensity = 2;
        draw(0);
        light.intensity = 3;
        light.intensity = 2;
        draw(1);
        expect(bindLight).toHaveBeenCalledTimes(4);
        expect(transferToEffect).toHaveBeenCalledTimes(2);
        // Back to the intensity of the first draw, which the data no longer holds.
        light.intensity = 1;
        draw(0);
        expect(transferToEffect).toHaveBeenCalledTimes(3);
        expect(lastUploaded("vLightDiffuse")).toEqual([1, 1, 1, Number.MAX_VALUE]);
        // The next render writes the data once, with the intensity set before it.
        scene.incrementRenderId();
        light.intensity = 4;
        draw(1);
        draw(0);
        expect(bindLight).toHaveBeenCalledTimes(7);
        expect(transferToEffect).toHaveBeenCalledTimes(4);
        expect(lastUploaded("vLightDiffuse")).toEqual([4, 4, 4, Number.MAX_VALUE]);
    });

    // A subclass can give intensity its own initial value (an accessor in Light would make this TS2610).
    class BrightPointLight extends PointLight {
        public override intensity = 2;
    }

    it("keeps intensity a field of the light, which a subclass can override", () => {
        expect(Object.keys(hemisphericLight())).toContain("intensity");
        const { light, lastUploaded } = createLight(true, new BrightPointLight("bright", new Vector3(0, 1, 0), scene));
        expect(Object.keys(light)).toContain("intensity");
        light._bindLight(0, scene, effect, true);
        expect(lastUploaded("vLightDiffuse")).toEqual([2, 2, 2, Number.MAX_VALUE]);
    });

    const lightChanges: [string, string, (light: Light) => void, (light: Light) => number[]][] = [
        ["intensity", "vLightDiffuse", (light) => (light.intensity = 2), (light) => [2, 2, 2, light.range]],
        ["radius", "vLightSpecular", (light) => (light.radius = 0.5), (light) => [1, 1, 1, light.radius]],
        ["range", "vLightDiffuse", (light) => (light.range = 10), (light) => [1, 1, 1, light.range]],
        [
            "intensity mode",
            "vLightDiffuse",
            (light) => (light.intensityMode = Light.INTENSITYMODE_LUMINANCE),
            (light) => [...Array<number>(3).fill(light.getScaledIntensity()), light.range],
        ],
    ];
    it.each(lightChanges)("uploads a light's %s changed between two binds of a render with its specular color", (_, uniform, change, expected) => {
        // Two OpenPBR rendering groups, as a rendering group callback changes the light between them.
        const { light, update, lastUploaded } = createLight(true, new DirectionalLight("light", new Vector3(0, -1, 0), scene));
        light._bindLight(0, scene, effect, true);
        const uploadedBefore = lastUploaded(uniform);
        change(light);
        expect(expected(light)).not.toEqual(uploadedBefore);
        light._bindLight(0, scene, effect, true);
        expect(update).toHaveBeenCalledTimes(2);
        expect(lastUploaded(uniform)).toEqual(expected(light));

        // Setting the same value again keeps the data of the render.
        change(light);
        light._bindLight(0, scene, effect, true);
        expect(update).toHaveBeenCalledTimes(2);
    });

    it("updates the uniforms for every bind without a uniform buffer", () => {
        const { light, update } = createLight(false, hemisphericLight());
        for (const useSpecular of [false, true, false, true]) {
            light._bindLight(0, scene, effect, useSpecular);
        }
        expect(update).toHaveBeenCalledTimes(4);
    });
});

// Without uniform buffers (WebGL1), the light's specular data is a uniform of the effect only when its fragment shader declares one.
describe("Light specular data without uniform buffers", () => {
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

    // Returns how the light declaration of a fragment shader without uniform buffers declares light 0's specular data, under the given defines.
    const declareSpecularData = (defines: string) => {
        const options = {
            defines: defines.split("\n"),
            indexParameters: {},
            isFragment: true,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers: false,
            shadersRepository: "",
            includesShadersStore: {},
            processor: null,
            version: "100",
            platformName: "WEBGL1",
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let code = "";
        PreProcess(lightFragmentDeclaration.shader.replace(/\{X\}/g, "0"), options, (processed) => (code = processed), engine);
        return code.match(/^.*\bvLightSpecular0\b.*$/m)?.[0].trim();
    };

    it.each([
        // PBRMaterial reads the light's radius from it with or without SPECULARTERM.
        ["PBRMaterial", () => new PBRMaterial("pbr", scene), "uniform vec4 vLightSpecular0;"],
        // The positive control: StandardMaterial reads it only with SPECULARTERM.
        ["StandardMaterial", () => new StandardMaterial("standard", scene), "vec4 vLightSpecular0=vec4(0.);"],
    ] as const)("declares the specular data of a black specular light for %s", async (_, createMaterial, declaration) => {
        const light = new PointLight("light", new Vector3(0, 1, 0), scene);
        light.specular = new Color3(0, 0, 0);
        const mesh = CreateBox("box", {}, scene);
        const material = createMaterial();
        mesh.material = material;
        const subMesh = mesh.subMeshes[0];
        await vi.waitFor(() => expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true));
        const defines = subMesh.materialDefines as MaterialDefines;
        expect(defines["LIGHT0"]).toBe(true);
        expect(defines["SPECULARTERM"]).toBe(false);
        expect(declareSpecularData(defines.toString())).toBe(declaration);
    });

    // The node PBR block sets PBR, and OpenPBR's fragment shader OPENPBR_FRAGMENT_SHADER.
    it.each(["PBR", "OPENPBR_FRAGMENT_SHADER"])("declares the specular data without SPECULARTERM under %s", (define) => {
        expect(declareSpecularData(`#define LIGHT0\n#define ${define}`)).toBe("uniform vec4 vLightSpecular0;");
        expect(declareSpecularData("#define LIGHT0")).toBe("vec4 vLightSpecular0=vec4(0.);");
    });
});
