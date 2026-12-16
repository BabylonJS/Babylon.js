import { expect, test, type Page } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

type UniformShape = { size: number; type: string; arraySize?: number };

// A shadow map that binds another material than the one the depth effect of a non-standalone ShadowDepthWrapper is built from
// (setMaterialForRenderPass) draws the caster only when the Material block of that material has the layout the depth effect reads
const cases: { title: string; source: UniformShape; bound: UniformShape; drawn: boolean }[] = [
    { title: "same shape (vec4[2])", source: { size: 4, type: "vec4", arraySize: 2 }, bound: { size: 4, type: "vec4", arraySize: 2 }, drawn: true },
    { title: "float[2] in place of vec4[2]", source: { size: 4, type: "vec4", arraySize: 2 }, bound: { size: 1, type: "float", arraySize: 2 }, drawn: false },
    { title: "vec4[4] in place of mat4", source: { size: 16, type: "mat4" }, bound: { size: 4, type: "vec4", arraySize: 4 }, drawn: false },
];

async function drawShadowMap(page: Page, testCase: (typeof cases)[number]) {
    const globalConfig = getGlobalConfig();

    await page.goto(globalConfig.baseUrl + "/empty.html", { timeout: 0 });
    await page.waitForSelector("#babylon-canvas", { timeout: 20000 });
    await page.waitForFunction(() => window.BABYLON);
    await page.evaluate(evaluateInitEngineForVisualization, {
        engineName: "webgl2",
        useLargeWorldRendering: false,
        useReverseDepthBuffer: "false",
        useNonCompatibilityMode: "false",
        baseUrl: globalConfig.baseUrl,
    });

    const result = await page.evaluate(async ({ source, bound }) => {
        const B = window.BABYLON;
        const engine = window.engine;
        if (!(engine instanceof B.Engine) || engine.webGLVersion !== 2) {
            throw new Error("The shadow map layout test needs a WebGL2 engine");
        }
        const gl = engine._gl;
        const scene = new B.Scene(engine);
        const camera = new B.FreeCamera("camera", new B.Vector3(0, 4, -6), scene);
        camera.setTarget(B.Vector3.Zero());
        const light = new B.DirectionalLight("light", new B.Vector3(0, -1, 0), scene);
        light.position.set(0, 5, 0);

        // a uniform that only takes room in the Material block: both shapes of a case have the same offset and the same padded size
        class PairPlugin extends B.MaterialPluginBase {
            private _shape: UniformShape;
            constructor(material: InstanceType<typeof B.Material>, shape: UniformShape) {
                super(material, "Pair", 600, { PAIR: false });
                this._shape = shape;
                this._enable(true);
            }
            override prepareDefines(defines: any) {
                defines.PAIR = true;
            }
            override getClassName() {
                return "ShadowDepthWrapperLayoutPairPlugin";
            }
            override getUniforms() {
                const { type, arraySize } = this._shape;
                return { ubo: [{ name: "pair", ...this._shape }], fragment: `#ifdef PAIR\nuniform ${type} pair${arraySize ? `[${arraySize}]` : ""};\n#endif` };
            }
        }

        const sphere = B.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 16 }, scene);
        const sourceMaterial = new B.StandardMaterial("source", scene);
        new PairPlugin(sourceMaterial, source);
        const wrapper = new B.ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;
        sphere.material = sourceMaterial;

        const generator = new B.ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;
        const boundMaterial = new B.StandardMaterial("bound", scene);
        new PairPlugin(boundMaterial, bound);
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

        let draws = 0;
        generator.onBeforeShadowMapRenderObservable.add(() => draws++);
        let mismatches = 0;
        const warn = B.Logger.Warn;
        B.Logger.Warn = (message: string | any[], limit?: number) => {
            if (String(message).includes("does not match")) {
                mismatches++;
            }
            warn(message, limit);
        };

        const render = async () => {
            scene.render();
            await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        // the source effect compiles asynchronously: the caster is either drawn or left out once it is ready
        for (let frame = 0; frame < 300 && !draws && !mismatches; frame++) {
            await render();
        }
        for (let frame = 0; frame < 10; frame++) {
            await render();
        }

        const glError = gl.getError();
        const pixels = (await shadowMap.readPixels()) as ArrayLike<number> | null;
        const readError = gl.getError();
        const material = (m: InstanceType<typeof B.Material>) => (m as any)._uniformBuffer;
        const sameOffsetAndSize =
            material(boundMaterial)._uniformLocations["pair"] === material(sourceMaterial)._uniformLocations["pair"] &&
            material(boundMaterial)._uniformSizes["pair"] === material(sourceMaterial)._uniformSizes["pair"];
        // the shadow map is cleared to the far depth: the caster covers its center, not its corners
        let covered = 0;
        let centerCovered = false;
        if (pixels) {
            const stride = pixels.length / (64 * 64);
            for (let index = stride; index < pixels.length; index += stride) {
                if (pixels[index] !== pixels[0]) {
                    covered++;
                }
            }
            centerCovered = pixels[(32 * 64 + 32) * stride] !== pixels[0];
        }

        B.Logger.Warn = warn;
        scene.dispose();
        engine.dispose();
        window.engine = null;

        return { draws, mismatches, read: !!pixels, covered, centerCovered, glError, readError, sameOffsetAndSize };
    }, testCase);

    expect(result.sameOffsetAndSize).toBe(true);
    expect(result.glError).toBe(0);
    expect(result.readError).toBe(0);
    expect(result.read).toBe(true);
    return result;
}

for (const testCase of cases.filter(({ drawn }) => drawn)) {
    test(`WebGL2 shadow map with distinct source and bound materials, ${testCase.title}: drawn`, async ({ page }) => {
        const result = await drawShadowMap(page, testCase);
        expect(result.draws).toBeGreaterThan(0);
        expect(result.centerCovered).toBe(true);
        expect(result.mismatches).toBe(0);
    });
}

for (const testCase of cases.filter(({ drawn }) => !drawn)) {
    test(`WebGL2 shadow map with distinct source and bound materials, ${testCase.title}: left out`, async ({ page }) => {
        const result = await drawShadowMap(page, testCase);
        expect(result.draws).toBe(0);
        expect(result.covered).toBe(0);
        expect(result.centerCovered).toBe(false);
        expect(result.mismatches).toBe(1);
    });
}

// A ShaderMaterial bound in the shadow map pass with no buffer for the Material block is drawn with the depth effect only when the
// linked depth program does not have that block: the source material declares it only under a define
async function drawUnboundShaderMaterial(page: Page, sourceReadsBlock: boolean) {
    const globalConfig = getGlobalConfig();

    await page.goto(globalConfig.baseUrl + "/empty.html", { timeout: 0 });
    await page.waitForSelector("#babylon-canvas", { timeout: 20000 });
    await page.waitForFunction(() => window.BABYLON);
    await page.evaluate(evaluateInitEngineForVisualization, {
        engineName: "webgl2",
        useLargeWorldRendering: false,
        useReverseDepthBuffer: "false",
        useNonCompatibilityMode: "false",
        baseUrl: globalConfig.baseUrl,
    });

    const result = await page.evaluate(async (sourceReadsBlock) => {
        const B = window.BABYLON;
        const engine = window.engine;
        if (!(engine instanceof B.Engine) || engine.webGLVersion !== 2) {
            throw new Error("The shadow map binding test needs a WebGL2 engine");
        }
        const gl = engine._gl;
        const scene = new B.Scene(engine);
        const camera = new B.FreeCamera("camera", new B.Vector3(0, 4, -6), scene);
        camera.setTarget(B.Vector3.Zero());
        const light = new B.DirectionalLight("light", new B.Vector3(0, -1, 0), scene);
        light.position.set(0, 5, 0);

        // a ShaderMaterial source with a named Material buffer: its vertex shader declares and reads the block only when DISPLACE is
        // defined (a zero displacement: the caster keeps its place). Without DISPLACE, the block is compiled out of the program (a
        // declared block stays active even when unread: shared and std140 layouts)
        const materialBuffer = new B.UniformBuffer(engine, undefined, false, "Material");
        materialBuffer.addUniform("displacement", 3);
        materialBuffer.create();
        materialBuffer.updateFloat3("displacement", 0, 0, 0);
        materialBuffer.update();
        const sphere = B.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 16 }, scene);
        const sourceMaterial = new B.ShaderMaterial(
            "source",
            scene,
            {
                vertexSource:
                    "precision highp float;\nattribute vec3 position;\nuniform mat4 world;\nuniform mat4 viewProjection;\n#ifdef DISPLACE\nuniform Material {\n    vec3 displacement;\n};\n#endif\nvoid main(void) {\n    vec3 positionUpdated = position;\n#ifdef DISPLACE\n    positionUpdated += displacement;\n#endif\n    gl_Position = viewProjection * world * vec4(positionUpdated, 1.0);\n}",
                fragmentSource: "precision highp float;\nvoid main(void) {\n    gl_FragColor = vec4(1.0);\n}",
            },
            { attributes: ["position"], uniforms: ["world", "viewProjection"], uniformBuffers: ["Material"], defines: sourceReadsBlock ? ["#define DISPLACE"] : [] }
        );
        sourceMaterial.setUniformBuffer("Material", materialBuffer);
        const wrapper = new B.ShadowDepthWrapper(sourceMaterial, scene);
        sourceMaterial.shadowDepthWrapper = wrapper;
        sphere.material = sourceMaterial;

        const generator = new B.ShadowGenerator(64, light);
        generator.addShadowCaster(sphere);
        const shadowMap = generator.getShadowMap()!;
        const boundMaterial = new B.ShaderMaterial(
            "bound",
            scene,
            {
                vertexSource:
                    "precision highp float;\nattribute vec3 position;\nuniform mat4 world;\nuniform mat4 viewProjection;\nvoid main(void) {\n    gl_Position = viewProjection * world * vec4(position, 1.0);\n}",
                fragmentSource: "precision highp float;\nvoid main(void) {\n    gl_FragColor = vec4(1.0);\n}",
            },
            // it binds the matrices the depth program reads: the shadow generator leaves them to the material of the pass
            { attributes: ["position"], uniforms: ["world", "viewProjection"] }
        );
        boundMaterial.shadowDepthWrapper = wrapper;
        sphere.setMaterialForRenderPass(shadowMap.renderPassId, boundMaterial);

        // the observers of the draw are notified for a skipped draw too
        let depthEffect: InstanceType<typeof B.Effect> | null = null;
        generator.onBeforeShadowMapRenderObservable.add((effect) => (depthEffect = effect));
        let unbound = 0;
        const warn = B.Logger.Warn;
        B.Logger.Warn = (message: string | any[], limit?: number) => {
            if (String(message).includes("no uniform buffer is bound")) {
                unbound++;
            }
            warn(message, limit);
        };

        const render = async () => {
            scene.render();
            await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        for (let frame = 0; frame < 300 && !depthEffect; frame++) {
            await render();
        }
        for (let frame = 0; frame < 10; frame++) {
            await render();
        }

        const blockActive = depthEffect ? (depthEffect as InstanceType<typeof B.Effect>)._isUniformBlockActive("Material") : null;
        const glError = gl.getError();
        const pixels = (await shadowMap.readPixels()) as ArrayLike<number> | null;
        const readError = gl.getError();
        let covered = 0;
        let centerCovered = false;
        if (pixels) {
            const stride = pixels.length / (64 * 64);
            for (let index = stride; index < pixels.length; index += stride) {
                if (pixels[index] !== pixels[0]) {
                    covered++;
                }
            }
            centerCovered = pixels[(32 * 64 + 32) * stride] !== pixels[0];
        }

        B.Logger.Warn = warn;
        materialBuffer.dispose();
        scene.dispose();
        engine.dispose();
        window.engine = null;

        return { blockActive, unbound, read: !!pixels, covered, centerCovered, glError, readError };
    }, sourceReadsBlock);

    expect(result.glError).toBe(0);
    expect(result.readError).toBe(0);
    expect(result.read).toBe(true);
    expect(result.blockActive).toBe(sourceReadsBlock);
    return result;
}

test("WebGL2 shadow map, ShaderMaterial bound with no Material buffer, depth program that reads the block: not drawn", async ({ page }) => {
    const result = await drawUnboundShaderMaterial(page, true);
    expect(result.covered).toBe(0);
    expect(result.centerCovered).toBe(false);
    expect(result.unbound).toBe(1);
});

test("WebGL2 shadow map, ShaderMaterial bound with no Material buffer, depth program without the block: drawn", async ({ page }) => {
    const result = await drawUnboundShaderMaterial(page, false);
    expect(result.centerCovered).toBe(true);
    expect(result.unbound).toBe(0);
});
