import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// Real WebGL2 OVR_multiview2 regression verifying both eye outputs for GlowLayer and ParticleSystem/GPUParticleSystem:
// - compares each multiview eye layer against its isolated mono render
// - verifies distinct left/right parallax in both eyes (proving the right eye does not sample/project the left eye)
// - verifies a mono RenderTargetTexture using the XR rig parent as activeCamera draws particles cleanly alongside multiview
// - asserts zero GL errors across every draw.
test("renders distinct per-eye GlowLayer and particle outputs with WebGL2 multiview", async ({ page }) => {
    await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);

    const result = await page.evaluate(async () => {
        const BABYLON = window.BABYLON;
        const size = 64;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const engine = new BABYLON.Engine(canvas, false);
        try {
            if (!engine.getCaps().multiview) {
                return { skipped: "Requires WebGL2 with OVR_multiview2 and uniform buffers." };
            }

            const gl = (engine as any)._gl as WebGL2RenderingContext;
            const projection = BABYLON.Matrix.PerspectiveFovLH(2 * Math.atan(0.5), 1, 0.1, 100);

            const createRig = (scene: BABYLON.Scene) => {
                const parent = new BABYLON.FreeCamera("head", BABYLON.Vector3.Zero(), scene);
                parent.freezeProjectionMatrix(projection.clone());
                parent.cameraRigMode = BABYLON.Camera.RIG_MODE_CUSTOM;
                // Eyes at x = -1 and x = +1 looking along +z so an object at (0, 0, 4) projects to
                // x_ndc = +0.5 (pixel ~48) in the left eye and x_ndc = -0.5 (pixel ~16) in the right eye.
                const eyes = [-1, 1].map((x, idx) => {
                    const eye = new BABYLON.TargetCamera(`eye${idx}`, new BABYLON.Vector3(x, 0, 0), scene);
                    eye.isRigCamera = true;
                    eye.rigParent = parent;
                    eye.freezeProjectionMatrix(projection.clone());
                    return eye;
                });
                parent._rigCameras.push(...eyes);
                const multiviewParent = parent as any;
                multiviewParent._resizeOrCreateMultiviewTexture(size, size);
                const output = multiviewParent._multiviewTexture;
                multiviewParent._multiviewTexture = null;
                parent.outputRenderTarget = output;
                parent._renderingMultiview = true;
                return { parent, eyes, output };
            };

            const readMultiviewRow = (output: any, layer: number, y: number) => {
                const row = new Uint8Array(size * 4);
                const fb = gl.createFramebuffer();
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
                gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, output.renderTarget._colorTextureArray, 0, layer);
                gl.readPixels(0, y, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.deleteFramebuffer(fb);
                return Array.from(row);
            };

            const readCanvasRow = (y: number) => {
                const row = new Uint8Array(size * 4);
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
                gl.readPixels(0, y, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
                return Array.from(row);
            };

            const maxRedAtRange = (row: number[], xStart: number, xEnd: number) => {
                let peak = 0;
                for (let x = xStart; x < xEnd; x++) {
                    peak = Math.max(peak, row[x * 4]);
                }
                return peak;
            };

            const maxRedAbsDiff = (a: number[], b: number[]) => {
                let diff = 0;
                for (let x = 0; x < size; x++) {
                    diff = Math.max(diff, Math.abs(a[x * 4] - b[x * 4]));
                }
                return diff;
            };

            // --- 1. GlowLayer multiview vs isolated per-eye renders ---
            // Keep the base mesh black so 100% of red output comes from GlowLayer's customEmissiveColorSelector.
            const glowScene = new BABYLON.Scene(engine);
            glowScene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
            const glowRig = createRig(glowScene);
            const emitter = BABYLON.MeshBuilder.CreateBox("glowBox", { size: 0.45 }, glowScene);
            emitter.position.set(0, 0, 4);
            const baseMat = new BABYLON.StandardMaterial("blackMat", glowScene);
            baseMat.disableLighting = true;
            baseMat.emissiveColor = BABYLON.Color3.Black();
            emitter.material = baseMat;
            const glowLayer = new BABYLON.GlowLayer("glow", glowScene, { mainTextureFixedSize: 64, blurKernelSize: 16 });
            glowLayer.intensity = 1.0;
            glowLayer.customEmissiveColorSelector = (mesh, _subMesh, _material, result) => {
                if (mesh === emitter) {
                    result.set(1, 0, 0, 1);
                } else {
                    result.set(0, 0, 0, 0);
                }
            };

            // Isolate left and right eye mono renders first.
            glowScene.activeCamera = glowRig.eyes[0];
            await glowScene.whenReadyAsync();
            for (let i = 0; i < 3; i++) {
                glowScene.render();
            }
            const glowMonoLeftRow = readCanvasRow(size / 2);

            glowScene.activeCamera = glowRig.eyes[1];
            for (let i = 0; i < 3; i++) {
                glowScene.render();
            }
            const glowMonoRightRow = readCanvasRow(size / 2);

            // Switch to multiview rig parent and read both layers.
            glowScene.activeCamera = glowRig.parent;
            await glowScene.whenReadyAsync();
            for (let i = 0; i < 3; i++) {
                glowScene.render();
            }
            const glowMvLeftRow = readMultiviewRow(glowRig.output, 0, size / 2);
            const glowMvRightRow = readMultiviewRow(glowRig.output, 1, size / 2);
            const glowError = gl.getError();
            glowScene.dispose();

            // --- 2. ParticleSystem + mono RTT sharing the XR rig parent ---
            const psScene = new BABYLON.Scene(engine);
            psScene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
            const psRig = createRig(psScene);

            const whiteTex = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, psScene, false, false);
            const ps = new BABYLON.ParticleSystem("ps", 4, psScene);
            ps.particleTexture = whiteTex;
            ps.emitter = new BABYLON.Vector3(0, 0, 4);
            ps.minEmitBox = BABYLON.Vector3.Zero();
            ps.maxEmitBox = BABYLON.Vector3.Zero();
            ps.minEmitPower = 0;
            ps.maxEmitPower = 0;
            ps.minSize = 0.7;
            ps.maxSize = 0.7;
            ps.color1 = new BABYLON.Color4(1, 0, 0, 1);
            ps.color2 = new BABYLON.Color4(1, 0, 0, 1);
            ps.colorDead = new BABYLON.Color4(1, 0, 0, 1);
            ps.emitRate = 200;
            ps.manualEmitCount = 4;
            ps.minLifeTime = 10;
            ps.maxLifeTime = 10;
            ps.start();

            // Also attach a mono RTT explicitly driven by the XR rig parent camera to verify mono vs multiview shader selection.
            const monoRtt = new BABYLON.RenderTargetTexture("monoParticleRtt", size, psScene);
            monoRtt.activeCamera = psRig.parent;
            monoRtt.renderParticles = true;
            psScene.customRenderTargets.push(monoRtt);

            // Isolated mono left and right eyes.
            psScene.activeCamera = psRig.eyes[0];
            await psScene.whenReadyAsync();
            for (let i = 0; i < 3; i++) {
                psScene.render();
            }
            const psMonoLeftRow = readCanvasRow(size / 2);

            psScene.activeCamera = psRig.eyes[1];
            for (let i = 0; i < 3; i++) {
                psScene.render();
            }
            const psMonoRightRow = readCanvasRow(size / 2);

            // Multiview render (alongside the mono RTT using psRig.parent).
            psScene.activeCamera = psRig.parent;
            await psScene.whenReadyAsync();
            for (let i = 0; i < 3; i++) {
                psScene.render();
            }
            const psMvLeftRow = readMultiviewRow(psRig.output, 0, size / 2);
            const psMvRightRow = readMultiviewRow(psRig.output, 1, size / 2);
            const psError = gl.getError();
            psScene.dispose();

            // --- 3. GPUParticleSystem multiview vs isolated per-eye renders (when supported) ---
            let gpuChecked = false;
            let gpuError = 0;
            let gpuLeftDiff = 0;
            let gpuRightDiff = 0;
            let gpuMvLeftRightHalf = 0;
            let gpuMvLeftLeftHalf = 0;
            let gpuMvRightLeftHalf = 0;
            let gpuMvRightRightHalf = 0;

            if (BABYLON.GPUParticleSystem.IsSupported) {
                gpuChecked = true;
                const gpuScene = new BABYLON.Scene(engine);
                gpuScene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                const gpuRig = createRig(gpuScene);
                const gpuTex = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, gpuScene, false, false);
                const gpuPs = new BABYLON.GPUParticleSystem("gpuPs", { capacity: 16 }, gpuScene);
                gpuPs.particleTexture = gpuTex;
                gpuPs.emitter = new BABYLON.Vector3(0, 0, 4);
                gpuPs.minEmitBox = BABYLON.Vector3.Zero();
                gpuPs.maxEmitBox = BABYLON.Vector3.Zero();
                gpuPs.minEmitPower = 0;
                gpuPs.maxEmitPower = 0;
                gpuPs.minSize = 0.7;
                gpuPs.maxSize = 0.7;
                gpuPs.color1 = new BABYLON.Color4(1, 0, 0, 1);
                gpuPs.color2 = new BABYLON.Color4(1, 0, 0, 1);
                gpuPs.colorDead = new BABYLON.Color4(1, 0, 0, 1);
                gpuPs.emitRate = 1000;
                gpuPs.minLifeTime = 10;
                gpuPs.maxLifeTime = 10;
                gpuPs.preWarmCycles = 10;
                gpuPs.preWarmStepOffset = 1;
                gpuPs.start();

                // Start directly on the multiview rig parent so transform-feedback simulation runs
                // while the multiview framebuffer is bound (verifying zero GL_INVALID_OPERATION).
                gpuScene.activeCamera = gpuRig.parent;
                await gpuScene.whenReadyAsync();
                for (let i = 0; i < 6; i++) {
                    gpuScene.render();
                }
                const gpuMvLeftRow = readMultiviewRow(gpuRig.output, 0, size / 2);
                const gpuMvRightRow = readMultiviewRow(gpuRig.output, 1, size / 2);
                gpuError = gl.getError();

                gpuScene.activeCamera = gpuRig.eyes[0];
                for (let i = 0; i < 4; i++) {
                    gpuScene.render();
                }
                const gpuMonoLeftRow = readCanvasRow(size / 2);

                gpuScene.activeCamera = gpuRig.eyes[1];
                for (let i = 0; i < 4; i++) {
                    gpuScene.render();
                }
                const gpuMonoRightRow = readCanvasRow(size / 2);
                gpuLeftDiff = maxRedAbsDiff(gpuMvLeftRow, gpuMonoLeftRow);
                gpuRightDiff = maxRedAbsDiff(gpuMvRightRow, gpuMonoRightRow);
                gpuMvLeftRightHalf = maxRedAtRange(gpuMvLeftRow, 38, 58);
                gpuMvLeftLeftHalf = maxRedAtRange(gpuMvLeftRow, 6, 26);
                gpuMvRightLeftHalf = maxRedAtRange(gpuMvRightRow, 6, 26);
                gpuMvRightRightHalf = maxRedAtRange(gpuMvRightRow, 38, 58);
                gpuScene.dispose();
            }

            return {
                glowError,
                psError,
                gpuChecked,
                gpuError,
                glowLeftDiff: maxRedAbsDiff(glowMvLeftRow, glowMonoLeftRow),
                glowRightDiff: maxRedAbsDiff(glowMvRightRow, glowMonoRightRow),
                psLeftDiff: maxRedAbsDiff(psMvLeftRow, psMonoLeftRow),
                psRightDiff: maxRedAbsDiff(psMvRightRow, psMonoRightRow),
                gpuLeftDiff,
                gpuRightDiff,
                glowMonoLeftRightHalf: maxRedAtRange(glowMonoLeftRow, 38, 58),
                glowMonoLeftLeftHalf: maxRedAtRange(glowMonoLeftRow, 6, 26),
                glowMonoRightLeftHalf: maxRedAtRange(glowMonoRightRow, 6, 26),
                glowMonoRightRightHalf: maxRedAtRange(glowMonoRightRow, 38, 58),
                glowMvLeftRightHalf: maxRedAtRange(glowMvLeftRow, 38, 58),
                glowMvLeftLeftHalf: maxRedAtRange(glowMvLeftRow, 6, 26),
                glowMvRightLeftHalf: maxRedAtRange(glowMvRightRow, 6, 26),
                glowMvRightRightHalf: maxRedAtRange(glowMvRightRow, 38, 58),
                psMonoLeftRightHalf: maxRedAtRange(psMonoLeftRow, 38, 58),
                psMonoLeftLeftHalf: maxRedAtRange(psMonoLeftRow, 6, 26),
                psMonoRightLeftHalf: maxRedAtRange(psMonoRightRow, 6, 26),
                psMonoRightRightHalf: maxRedAtRange(psMonoRightRow, 38, 58),
                psMvLeftRightHalf: maxRedAtRange(psMvLeftRow, 38, 58),
                psMvLeftLeftHalf: maxRedAtRange(psMvLeftRow, 6, 26),
                psMvRightLeftHalf: maxRedAtRange(psMvRightRow, 6, 26),
                psMvRightRightHalf: maxRedAtRange(psMvRightRow, 38, 58),
                gpuMvLeftRightHalf,
                gpuMvLeftLeftHalf,
                gpuMvRightLeftHalf,
                gpuMvRightRightHalf,
            };
        } finally {
            engine.dispose();
        }
    });

    test.skip("skipped" in result, "skipped" in result ? result.skipped : "");
    if ("skipped" in result) {
        return;
    }

    expect(result.glowError).toBe(0);
    expect(result.psError).toBe(0);

    // GlowLayer (base mesh is black; all red comes from GlowLayer): each eye matches its isolated mono render.
    expect(result.glowMonoLeftRightHalf).toBeGreaterThan(80);
    expect(result.glowMonoLeftLeftHalf).toBeLessThan(20);
    expect(result.glowMonoRightLeftHalf).toBeGreaterThan(80);
    expect(result.glowMonoRightRightHalf).toBeLessThan(20);

    expect(result.glowMvLeftRightHalf).toBeGreaterThan(80);
    expect(result.glowMvLeftLeftHalf).toBeLessThan(20);
    expect(result.glowMvRightLeftHalf).toBeGreaterThan(80);
    expect(result.glowMvRightRightHalf).toBeLessThan(20);
    expect(result.glowLeftDiff).toBeLessThanOrEqual(4);
    expect(result.glowRightDiff).toBeLessThanOrEqual(4);

    // ParticleSystem: left eye projects to right half, right eye projects to left half, matching isolated mono renders.
    expect(result.psMonoLeftRightHalf).toBeGreaterThan(128);
    expect(result.psMonoLeftLeftHalf).toBeLessThan(32);
    expect(result.psMonoRightLeftHalf).toBeGreaterThan(128);
    expect(result.psMonoRightRightHalf).toBeLessThan(32);

    expect(result.psMvLeftRightHalf).toBeGreaterThan(128);
    expect(result.psMvLeftLeftHalf).toBeLessThan(32);
    expect(result.psMvRightLeftHalf).toBeGreaterThan(128);
    expect(result.psMvRightRightHalf).toBeLessThan(32);
    expect(result.psLeftDiff).toBeLessThanOrEqual(4);
    expect(result.psRightDiff).toBeLessThanOrEqual(4);

    if (result.gpuChecked) {
        expect(result.gpuError).toBe(0);
        expect(result.gpuMvLeftRightHalf).toBeGreaterThan(128);
        expect(result.gpuMvLeftLeftHalf).toBeLessThan(32);
        expect(result.gpuMvRightLeftHalf).toBeGreaterThan(128);
        expect(result.gpuMvRightRightHalf).toBeLessThan(32);
        expect(result.gpuLeftDiff).toBeLessThanOrEqual(4);
        expect(result.gpuRightDiff).toBeLessThanOrEqual(4);
    }
});
