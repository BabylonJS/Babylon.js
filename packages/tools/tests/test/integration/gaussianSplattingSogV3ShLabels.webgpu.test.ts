import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

// Raw SOG v3 assets whose attribute textures are padded (8x1 for 4 splats) while the SH label texture is compact (4x1): the
// index buffer is padded too, so padded draw slots must be culled before they read a label texel past the end of the texture.
// This is smoke coverage only: culled padded slots render identically either way, so the cull-before-label-read ordering is guarded by the\n// source-order unit test in babylon.gaussianSplatting.geometryRendering.test.ts. Here we only check compact labels render correctly without GPU errors.\n// The "full" asset has 8x1 labels and is the reference; the "compact" one must render identically and without GPU errors.
const ROOT = "https://sog-v3-sh.invalid/";
const ramp = (from: number, to: number) => Array.from({ length: 256 }, (_, i) => Number((from + ((to - from) * i) / 255).toFixed(4)));
const META = (labels: string) => ({
    version: 3,
    asset: { generator: "sog v3 sh label padding regression" },
    count: 4,
    means: { mins: [-1.5, -0.1, -0.1], maxs: [1.5, 0.1, 0.1], files: ["means_l.webp", "means_u.webp"] },
    scales: { codebook: ramp(-3.912, -0.5108), files: ["scales.webp"] },
    quats: { files: ["quats.webp"] },
    sh0: { codebook: ramp(0, 1.7725), files: ["sh0.webp"] },
    shN: { bands: 1, mins: -1, maxs: 1, codebook: ramp(-1, 1), files: ["shN_centroids.webp", labels] },
});
const SHARED: Record<string, string> = {
    "means_l.webp": "UklGRiQAAABXRUJQVlA4TBcAAAAvBwAAAB8QAoEU05zbMf9RBu6kGtH/EAA=",
    "means_u.webp": "UklGRiYAAABXRUJQVlA4TBoAAAAvBwAAAB8wgGLB5I5pYOkP4PzHBgMY8oj+Rw==",
    "scales.webp": "UklGRh4AAABXRUJQVlA4TBEAAAAvBwAAAAfQ3va2t/+BiOh/AAA=",
    "quats.webp": "UklGRh4AAABXRUJQVlA4TBEAAAAvBwAAAAdQwAIWsP+BiOh/AAA=",
    "sh0.webp": "UklGRiIAAABXRUJQVlA4TBYAAAAvBwAAEB8w//M//58xiwcAnPw/ov8h",
    "shN_centroids.webp": "UklGRiIAAABXRUJQVlA4TBYAAAAvvwAAAA8w//M///MfeJiDiP5HAAAA",
};
const FILES: Record<string, any> = {};
for (const [dir, labels, data] of [
    ["compact", "labels.webp", "UklGRhoAAABXRUJQVlA4TA4AAAAvAwAAAAcQEf0PRET/Aw=="],
    ["full", "labels.webp", "UklGRhoAAABXRUJQVlA4TA4AAAAvBwAAAAcQEf0PRET/Aw=="],
] as const) {
    FILES[`${dir}/meta.json`] = META(labels);
    FILES[`${dir}/${labels}`] = data;
    for (const name of Object.keys(SHARED)) {
        FILES[`${dir}/${name}`] = SHARED[name];
    }
}

for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`${engineName} raw SOG v3 SH renders identically with compact label textures and padded draw slots`, async ({ page }) => {
        test.setTimeout(90000);
        const config = getGlobalConfig();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(message.text());
            }
        });
        await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
        await page.route(ROOT + "**", (route) => {
            const entry = FILES[route.request().url().substring(ROOT.length)];
            if (entry === undefined) {
                return route.fulfill({ status: 404 });
            }
            return typeof entry === "string"
                ? route.fulfill({ status: 200, contentType: "image/webp", body: Buffer.from(entry, "base64") })
                : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(entry) });
        });
        await page.goto(config.baseUrl + "/empty.html");
        await page.waitForFunction(() => window.BABYLON?.Tools);
        if (engineName === "webgpu") {
            const supported = await page.evaluate(async () => !!navigator.gpu && !!(await navigator.gpu.requestAdapter()));
            test.skip(!supported, "WebGPU is not available");
        }
        await page.evaluate(evaluateInitEngineForVisualization, {
            engineName,
            useLargeWorldRendering: false,
            useReverseDepthBuffer: "false",
            useNonCompatibilityMode: "false",
            baseUrl: config.baseUrl,
        });

        const result = await page.evaluate(async (root: string) => {
            const B = window.BABYLON as any;
            const engine = window.engine!;
            const width = 800;
            const height = 200;
            engine.setSize(width, height);

            const render = async (dir: string) => {
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
                camera.setTarget(B.Vector3.Zero());
                camera.fovMode = B.Camera.FOVMODE_VERTICAL_FIXED;
                camera.fov = 2 * Math.atan(0.2);
                const loaded = await B.ImportMeshAsync(root + dir + "/meta.json", scene, { pluginOptions: { splat: { useSogTextures: true } } });
                const mesh = loaded.meshes[0];
                mesh.disableDepthSort = true;
                await scene.whenReadyAsync();
                let previous = "";
                let row: number[] = [];
                for (let frame = 0; frame < 300; frame++) {
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    const pixels = (await engine.readPixels(0, 0, width, height)) as Uint8Array;
                    row = Array.from(pixels.slice((height >> 1) * width * 4, ((height >> 1) + 1) * width * 4));
                    const key = row.join(",");
                    if (frame >= 20 && key === previous && [100, 300, 500, 700].every((x) => row[x * 4 + 3] > 0 && row[x * 4] + row[x * 4 + 1] + row[x * 4 + 2] > 0)) {
                        break;
                    }
                    previous = key;
                }
                scene.dispose();
                return row;
            };

            const full = await render("full");
            const compact = await render("compact");
            return { full, compact };
        }, ROOT);

        expect(errors).toEqual([]);
        for (const x of [100, 300, 500, 700]) {
            expect(result.compact[x * 4] + result.compact[x * 4 + 1] + result.compact[x * 4 + 2]).toBeGreaterThan(0);
        }
        expect(result.compact).toEqual(result.full);
    });
}
