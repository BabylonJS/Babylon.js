import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

type Vector = [number, number, number];

/** The normal textures of a case: what they hold, and the axes that have one. */
type NormalTextures = { normal: Vector; axes: ("X" | "Y" | "Z")[] } | null;

const Diagonal = 1 / Math.sqrt(3);

/** The normals of the quads: along each axis, and between the three axes, where the material blends its three textures. */
const QuadNormals: Vector[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
    [Diagonal, Diagonal, Diagonal],
    [-Diagonal, -Diagonal, -Diagonal],
];

/** A normal of a normal texture that leans along the tangent, with the sides of a 3-4-5 triangle. */
const LeaningNormal: Vector = [0.6, 0, 0.8];

/**
 * Renders a row of quads that face the camera, each with another normal, with a TriPlanarMaterial. Three hemispheric lights along
 * the axes of the world, a red, a green and a blue one, give each pixel the color 0.5 * normal + 0.5.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @param textures the normal textures of the material
 * @returns the normal that each quad was lit with
 */
const renderNormalsAsync = async (page: Page, engineName: "webgl2" | "webgpu", textures: NormalTextures): Promise<Vector[]> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!(window.BABYLON as any)?.TriPlanarMaterial);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(
            async ({ textures, quadNormals }) => {
                const B = window.BABYLON;
                const scene = new B.Scene(window.engine!);
                scene.clearColor = new B.Color4(0, 0, 0, 1);

                for (const axis of [B.Axis.X, B.Axis.Y, B.Axis.Z]) {
                    const light = new B.HemisphericLight("light", axis, scene);
                    light.diffuse = new B.Color3(axis.x, axis.y, axis.z);
                    light.specular = B.Color3.Black();
                }

                // One quad of size 1 per normal, side by side in the plane z = 0, facing -z
                const vertexData = new B.VertexData();
                vertexData.positions = quadNormals.flatMap((_, i) => [i, 0, 0, i + 1, 0, 0, i + 1, 1, 0, i, 1, 0]);
                vertexData.normals = quadNormals.flatMap((normal) => [...normal, ...normal, ...normal, ...normal]);
                vertexData.indices = quadNormals.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map((index) => 4 * i + index));
                const quads = new B.Mesh("quads", scene);
                vertexData.applyToMesh(quads);

                const createTexture = (r: number, g: number, b: number) =>
                    B.RawTexture.CreateRGBATexture(new Uint8Array([r, g, b, 255]), 1, 1, scene, false, false, B.Texture.NEAREST_SAMPLINGMODE);
                const material = new (B as any).TriPlanarMaterial("triPlanar", scene);
                material.backFaceCulling = false;
                material.specularColor = B.Color3.Black();
                material.diffuseTextureX = material.diffuseTextureY = material.diffuseTextureZ = createTexture(255, 255, 255);
                if (textures) {
                    const [x, y, z] = textures.normal.map((value) => Math.round((0.5 * value + 0.5) * 255));
                    for (const axis of textures.axes) {
                        material["normalTexture" + axis] = createTexture(x, y, z);
                    }
                }
                quads.material = material;

                const camera = new B.FreeCamera("camera", new B.Vector3(quadNormals.length / 2, 0.5, -5), scene);
                camera.mode = B.Camera.ORTHOGRAPHIC_CAMERA;
                camera.orthoLeft = -quadNormals.length / 2;
                camera.orthoRight = quadNormals.length / 2;
                camera.orthoTop = 0.5;
                camera.orthoBottom = -0.5;

                // 9 pixels per quad, so that a quad has a pixel at its center
                const target = new B.RenderTargetTexture("target", { width: 9 * quadNormals.length, height: 9 }, scene);
                target.renderList = [quads];
                target.activeCamera = camera;
                scene.customRenderTargets.push(target);
                // Fail on a compilation error instead of waiting for a scene that never gets ready
                await new Promise<void>((resolve, reject) => {
                    material.onError = (_effect: unknown, errors: string) => reject(new Error(errors));
                    scene.whenReadyAsync(true).then(resolve, reject);
                });
                scene.render();

                const pixels = (await target.readPixels()) as Uint8Array;
                return quadNormals.map((_, i): [number, number, number] => {
                    const offset = 4 * (4 * 9 * quadNormals.length + 9 * i + 4);
                    return [0, 1, 2].map((channel) => (2 * pixels[offset + channel]) / 255 - 1) as [number, number, number];
                });
            },
            { textures, quadNormals: QuadNormals }
        );
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * The tests of the normals that a TriPlanarMaterial lights a mesh with.
 * @param engineName "webgl2" or "webgpu"
 */
export const testTriPlanarMaterialNormals = (engineName: "webgl2" | "webgpu") => {
    const unchanged = QuadNormals;
    // The tangent is the z axis on the planes that face the x axis, and the x axis on the others
    const leaning: Vector[] = [
        [0.8, 0, 0.6],
        [-0.8, 0, 0.6],
        [0.6, 0.8, 0],
        [0.6, -0.8, 0],
        [0.6, 0, 0.8],
        [0.6, 0, -0.8],
    ];
    const cases: [string, NormalTextures, Vector[]][] = [
        ["without normal textures", null, unchanged],
        ["with flat normal textures", { normal: [0, 0, 1], axes: ["X", "Y", "Z"] }, unchanged],
        ["with normal textures that lean along the tangent", { normal: LeaningNormal, axes: ["X", "Y", "Z"] }, leaning],
        ["with a normal texture for the y axis only", { normal: LeaningNormal, axes: ["Y"] }, [...unchanged.slice(0, 2), ...leaning.slice(2, 4), ...unchanged.slice(4, 6)]],
    ];
    for (const [name, textures, expected] of cases) {
        test(`A TriPlanarMaterial lights each side of a mesh with its normal (${name})`, async ({ page }) => {
            const normals = await renderNormalsAsync(page, engineName, textures);

            const message = JSON.stringify(normals.map((normal) => normal.map((value) => +value.toFixed(2))));
            for (let i = 0; i < expected.length; i++) {
                for (let axis = 0; axis < 3; axis++) {
                    expect(Math.abs(normals[i][axis] - expected[i][axis]), `The normal of quad ${i} in ${message}`).toBeLessThan(0.03);
                }
            }
        });
    }
};
