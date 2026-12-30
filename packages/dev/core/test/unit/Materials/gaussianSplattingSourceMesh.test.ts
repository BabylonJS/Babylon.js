import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { SpotLight } from "core/Lights/spotLight";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingCompoundMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingCompoundMesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { DepthRenderer } from "core/Rendering/depthRenderer";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";

describe("Gaussian splat material that draws the splats of another mesh", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 256;
        vi.spyOn(engine, "version", "get").mockReturnValue(2); // the spherical harmonics need WebGL2
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const createSplats = (name: string) => {
        const mesh = new GaussianSplattingMesh(name, null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(new ArrayBuffer(32));
        return mesh;
    };

    const formats = {
        "spherical harmonics": () => {
            const mesh = createSplats("splats with spherical harmonics");
            mesh.updateData(new ArrayBuffer(32), [new Uint8Array(16)], undefined, undefined, 1);
            return mesh;
        },
        compound: () => {
            const mesh = new GaussianSplattingCompoundMesh("compound", null, scene);
            mesh.disableDepthSort = true;
            mesh.addPart(createSplats("part"));
            return mesh;
        },
        SOG: () => {
            const mesh = createSplats("SOG splats");
            const texture = () => RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
            mesh.setSogTextureData({
                version: 2,
                splatCount: 1,
                shDegree: 0,
                shCoeffCount: 0,
                positions: new Float32Array(4),
                meansTextureL: texture(),
                meansTextureU: texture(),
                scalesTexture: texture(),
                quatsTexture: texture(),
                sh0Texture: texture(),
                meansMin: [0, 0, 0],
                meansMax: [1, 1, 1],
            });
            return mesh;
        },
    };
    const formatDefines = (defines: string) => defines.split("\n").filter((define) => /SH_DEGREE|IS_COMPOUND|USE_SOG/.test(define));

    const colorDefinesAsync = async (mesh: GaussianSplattingMesh, material = mesh.material!) => {
        const subMesh = mesh.subMeshes[0];
        await vi.waitFor(() => expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true));
        return formatDefines(subMesh.effect!.defines);
    };

    it.each([
        ["spherical harmonics", "#define SH_DEGREE 1", false, false],
        ["compound", "#define IS_COMPOUND", false, false],
        ["SOG", "#define USE_SOG", false, false],
        ["compound", "#define IS_COMPOUND", true, false],
        ["compound", "#define IS_COMPOUND", false, true],
    ] as const)("compiles the effect for the splats of the new source (%s %s, frozen %s, detached %s)", async (format, define, frozen, detached) => {
        const material = new GaussianSplattingMaterial("shared", scene);
        const source = createSplats("plain splats");
        const other = formats[format]();
        source.material = material;
        other.material = material;
        if (frozen) {
            material.freeze();
        }
        if (detached) {
            scene.removeMesh(other);
        }
        expect(await colorDefinesAsync(other)).not.toContain(define);

        source.dispose();
        expect(await colorDefinesAsync(other)).toContain(define);
    });

    it.each([
        ["disposed", false],
        ["replaced", false],
        ["disposed", true],
        ["replaced", true],
    ] as const)("compiles the effect of a mesh that uses the material only in a render pass when the source is %s (detached %s)", async (change, detached) => {
        const material = new GaussianSplattingMaterial("shared", scene);
        const source = createSplats("plain splats");
        const other = formats["spherical harmonics"]();
        source.material = material;
        other.material = material;
        const mesh = createSplats("splats");
        engine.currentRenderPassId = engine.createRenderPassId("render pass");
        mesh.setMaterialForRenderPass(engine.currentRenderPassId, material);
        expect(await colorDefinesAsync(mesh, material)).toContain("#define SH_DEGREE 0");
        if (detached) {
            scene.removeMesh(mesh);
        }

        if (change === "disposed") {
            source.dispose();
        } else {
            material.setSourceMesh(other);
        }
        expect(await colorDefinesAsync(mesh, material)).toContain("#define SH_DEGREE 1");
    });

    it.each(["depth", "shadow"])("draws the %s of the parts of the new source", async (pass) => {
        const depthRenderer = new DepthRenderer(scene);
        const generator = new ShadowGenerator(16, new SpotLight("light", Vector3.Zero(), Vector3.Forward(), 1, 1, scene));
        const definesAsync = async (mesh: GaussianSplattingMesh) => {
            const subMesh = mesh.subMeshes[0];
            const depth = pass === "depth";
            await vi.waitFor(() => expect(depth ? depthRenderer.isReady(subMesh, false) : generator.isReady(subMesh, false, true)).toBe(true));
            const effect = depth ? subMesh.effect : mesh.material!.shadowDepthWrapper!.getEffect(subMesh, generator, engine.currentRenderPassId)!.effect;
            return formatDefines(effect!.defines);
        };
        const material = new GaussianSplattingMaterial("shared", scene);
        const source = createSplats("plain splats");
        const compound = formats.compound();
        source.material = material;
        compound.material = material;
        expect(await definesAsync(compound)).not.toContain("#define IS_COMPOUND 1");

        source.dispose();
        expect(await definesAsync(compound)).toContain("#define IS_COMPOUND 1");
    });
});
