import { test, expect, type JSHandle, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { getGlobalConfig } from "@tools/test-tools";
import { type Scene } from "core/scene";
import { type ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { type FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";

test.beforeAll(async () => {
    // Set timeout for this hook.
    test.setTimeout(30000);
});

// if running in the CI we need to use the babylon snapshot when loading the tools
const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const url = (process.env.SANDBOX_BASE_URL || getGlobalConfig().baseUrl.replace(cdnPort, process.env.SANDBOX_PORT || ":1339")) + snapshot;

/**
 * Wait for the sandbox app to be fully rendered with CSS applied.
 * With Vite, the app loads via a CDN bootstrap → shim → async ES module chain.
 * CSS may not be applied when the "load" event fires, so we explicitly wait for
 * the app DOM, stylesheets, and fonts before interacting or taking screenshots.
 */
async function waitForSandboxReady(page: Page) {
    // Wait for the sandbox React app to render
    await page.waitForSelector("#canvasZone", { state: "visible" });
    // Ensure all stylesheets and fonts are loaded (prevents FOUC in screenshots)
    await page.evaluate(() => document.fonts.ready);
}

async function getSandboxScene(page: Page): Promise<JSHandle<Scene>> {
    return await page.evaluateHandle(async () => {
        const babylonGlobal = globalThis as typeof globalThis & {
            BABYLON?: {
                EngineStore: typeof import("core/Engines/engineStore").EngineStore;
            };
        };
        const findScene = (engineStore: typeof import("core/Engines/engineStore").EngineStore | undefined) => {
            const scenes = engineStore?.Instances.flatMap((engine) => engine.scenes) ?? [];
            for (let index = scenes.length - 1; index >= 0; index--) {
                if (scenes[index].getEngine().getRenderingCanvas()?.id === "renderCanvas") {
                    return scenes[index];
                }
            }
            return undefined;
        };

        let engineStore = babylonGlobal.BABYLON?.EngineStore;
        for (let attempt = 0; attempt < 100; attempt++) {
            if (!engineStore) {
                const engineStoreModuleUrl = performance.getEntriesByType("resource").find((entry) => entry.name.includes("/core/dist/Engines/engineStore.js"))?.name;
                if (engineStoreModuleUrl) {
                    const engineStoreModule = (await import(engineStoreModuleUrl)) as typeof import("core/Engines/engineStore");
                    engineStore = engineStoreModule.EngineStore;
                }
            }

            const scene = findScene(engineStore);
            if (scene?.cameras.some((camera) => camera.name === "default camera")) {
                return scene;
            }

            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("The Sandbox scene was not found");
    });
}

async function waitForSandboxLoad(page: Page): Promise<void> {
    // The inspector button only appears once a scene is loaded, preventing an early match during app startup.
    await expect(page.getByTitle("Display inspector")).toBeVisible({ timeout: 30000 });
    // DefaultLoadingScreen appends a canvas index to each loading div's ID.
    await expect(page.locator('[id^="babylonjsLoadingDiv"]')).toHaveCount(0, { timeout: 30000 });
}

async function dropTextFiles(page: Page, files: Array<{ name: string; path: string; contents: string }>): Promise<void> {
    const dataTransfer = await page.evaluateHandle((fileDefinitions) => {
        const transfer = new DataTransfer();
        for (const definition of fileDefinitions) {
            const file = new File([definition.contents], definition.name, { type: "model/vnd.usd" });
            Object.defineProperty(file, "webkitRelativePath", { value: definition.path });
            transfer.items.add(file);
        }
        return transfer;
    }, files);

    await page.dispatchEvent("#renderCanvas", "drop", { dataTransfer });
}

async function dropBinaryFile(page: Page, path: string, name: string): Promise<void> {
    const buffer = readFileSync(path);
    const dataTransfer = await page.evaluateHandle(
        ({ bytes, name }) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(bytes)], name));
            return transfer;
        },
        { bytes: [...buffer], name }
    );
    await page.dispatchEvent("#renderCanvas", "drop", { dataTransfer });
}

test("Sandbox is loaded (Desktop)", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });
    await waitForSandboxReady(page);
    // check snapshot of the page
    await expect(page).toHaveScreenshot({ maxDiffPixels: 4000 });
});

test("Sandbox exposes the render canvas and main controls without page errors", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });
    await waitForSandboxReady(page);

    await expect(page.locator("#renderCanvas")).toBeVisible();
    await expect(page.locator("#droptext")).toBeVisible();
    await expect(page.getByTitle("Open your scene from your hard drive (.babylon, .babylonproj, .gltf, .glb, .fbx, .obj, .usd, .usda, .usdc, .usdz)")).toBeVisible();
    expect(pageErrors).toHaveLength(0);
});

test("dropping an image to the sandbox", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });

    // Read your file into a buffer.
    const buffer = readFileSync(__dirname + "/LogoSandbox.png");

    // Create the DataTransfer and File
    const dataTransfer = await page.evaluateHandle((data) => {
        const dt = new DataTransfer();
        const file = new File([new Uint8Array(data)], "file.png", { type: "image/png" });
        dt.items.add(file);
        return dt;
    }, buffer.toJSON().data);

    // Now dispatch
    await page.dispatchEvent("#renderCanvas", "drop", { dataTransfer });
    await waitForSandboxLoad(page);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    // check snapshot of the rendering canvas (the full page includes Inspector, which has a lot of asynchrony and animation, making it hard to get a stable screenshot)
    await expect(page.locator("#renderCanvas")).toHaveScreenshot({ maxDiffPixels: 3000 });
    // but still check that the inspector is displayed
    await expect(page.locator("#babylon-inspector-container")).toBeVisible();
});

test("dropping a USD file to the sandbox", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);

    await dropTextFiles(page, [
        {
            name: "scene.usd",
            path: "scene.usd",
            contents: `#usda 1.0
(
    defaultPrim = "World"
    metersPerUnit = 1
    upAxis = "Y"
)
def Xform "World"
{
    def Cube "SandboxCube"
    {
        double size = 2
    }
}
`,
        },
    ]);

    const scene = await getSandboxScene(page);
    await expect.poll(async () => await scene.evaluate((loadedScene) => loadedScene.meshes.some((mesh) => mesh.name === "SandboxCube"))).toBe(true);
});

for (const extension of ["usda", "usdc", "usdz"]) {
    test(`dropping real ${extension.toUpperCase()} preserves USD prototype instances`, async ({ page }) => {
        test.setTimeout(60000);
        await page.goto(url, { waitUntil: "load" });
        await waitForSandboxReady(page);

        const buffer = readFileSync(`${__dirname}/../../babylonServer/public/babylonUsdImporter/testAssets/instances.${extension}`);
        const dataTransfer = await page.evaluateHandle(
            ({ bytes, extension }) => {
                const transfer = new DataTransfer();
                transfer.items.add(new File([new Uint8Array(bytes)], `instances.${extension}`));
                return transfer;
            },
            { bytes: [...buffer], extension }
        );
        await page.dispatchEvent("#renderCanvas", "drop", { dataTransfer });

        const scene = await getSandboxScene(page);
        const result = await scene.evaluate((loadedScene) => {
            const meshes = loadedScene.meshes.filter((mesh) => mesh.getTotalVertices() > 0);
            meshes.forEach((mesh) => mesh.computeWorldMatrix(true));
            return {
                meshes: meshes.length,
                instances: meshes.filter((mesh) => mesh.getClassName() === "InstancedMesh").length,
                sharedGeometry: meshes.length === 2 && meshes[0].geometry === meshes[1].geometry,
                vertices: meshes.map((mesh) => mesh.getTotalVertices()),
                indices: meshes.map((mesh) => Array.from(mesh.getIndices() ?? [])),
                translations: meshes.map((mesh) => mesh.getWorldMatrix().m[12]).sort((a, b) => a - b),
            };
        });
        expect(result.meshes).toBe(2);
        expect(result.instances).toBe(1);
        expect(result.sharedGeometry).toBe(true);
        expect(result.vertices).toEqual([3, 3]);
        expect(result.indices[0]).toHaveLength(3);
        expect(result.indices[1]).toEqual(result.indices[0]);
        expect(result.translations).toEqual([0, 2]);
    });
}

test("loading a real USDZ preserves packed and separate material textures", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);

    await dropBinaryFile(page, `${__dirname}/../../babylonServer/public/babylonUsdImporter/testAssets/material-textures.usdz`, "material-textures.usdz");

    const scene = await getSandboxScene(page);
    await expect.poll(async () => await scene.evaluate((loadedScene) => loadedScene.materials.some((material) => material.name === "Separate"))).toBe(true);
    const result = await scene.evaluate(async (loadedScene) => {
        const materials = loadedScene.materials as Array<
            import("core/Materials/material").Material & {
                metallic?: number;
                roughness?: number;
                metallicTexture?: import("core/Materials/Textures/baseTexture").BaseTexture | null;
                microSurfaceTexture?: import("core/Materials/Textures/baseTexture").BaseTexture | null;
                ambientTexture?: import("core/Materials/Textures/baseTexture").BaseTexture | null;
                emissiveColor?: import("core/Maths/math.color").Color3;
                emissiveTexture?: import("core/Materials/Textures/baseTexture").BaseTexture | null;
            }
        >;
        const packed = materials.find((material) => material.name === "Packed");
        const separate = materials.find((material) => material.name === "Separate");
        const hdr = materials.find((material) => material.name === "HdrEmissive");
        const hdrTexture = hdr?.emissiveTexture;
        const hdrPixels = (await hdrTexture?.readPixels()) as Float32Array | undefined;
        const internalTexture = hdrTexture?.getInternalTexture();
        return {
            packed: {
                metallic: packed?.metallic,
                roughness: packed?.roughness,
                metallicTexture: !!packed?.metallicTexture,
                roughnessTexture: !!packed?.microSurfaceTexture,
            },
            separate: {
                metallic: separate?.metallic,
                roughness: separate?.roughness,
                metallicTexture: !!separate?.metallicTexture,
                roughnessTexture: !!separate?.microSurfaceTexture,
                occlusionTexture: !!separate?.ambientTexture,
                distinct:
                    separate?.metallicTexture !== separate?.microSurfaceTexture &&
                    separate?.metallicTexture !== separate?.ambientTexture &&
                    separate?.microSurfaceTexture !== separate?.ambientTexture,
            },
            hdr: {
                combinedRed: hdrPixels && hdr?.emissiveColor ? hdrPixels[0] * hdr.emissiveColor.r : 0,
                green: hdrPixels?.[1] ?? 0,
                blue: hdrPixels?.[2] ?? 0,
                textureType: internalTexture?.type,
                samplingMode: internalTexture?.samplingMode,
                generateMipMaps: internalTexture?.generateMipMaps,
            },
        };
    });
    expect(result.packed).toEqual({ metallic: 1, roughness: 1, metallicTexture: true, roughnessTexture: true });
    expect(result.separate.metallic).toBeCloseTo(0.2);
    expect(result.separate).toMatchObject({ roughness: 1, metallicTexture: true, roughnessTexture: true, occlusionTexture: true, distinct: true });
    expect(result.hdr.combinedRed).toBeGreaterThan(1);
    expect(result.hdr.green).not.toBeCloseTo(result.hdr.blue);
    expect(result.hdr.samplingMode).toBe(Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
    expect(result.hdr.generateMipMaps).toBe(true);
});

test("loading real USD preserves bind pose matrices", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);
    await dropBinaryFile(page, `${__dirname}/../../babylonServer/public/babylonUsdImporter/testAssets/bind-pose.usda`, "bind-pose.usda");

    const scene = await getSandboxScene(page);
    const result = await scene.evaluate((loadedScene) => {
        const mesh = loadedScene.meshes.find((candidate) => candidate.name === "Spinner");
        const skeleton = loadedScene.skeletons[0];
        return {
            parent: mesh?.parent?.name,
            rest: skeleton?.bones[0].getRestMatrix().m[13],
            bind: skeleton?.bones[0].getBindMatrix().m[13],
            firstPosition: mesh?.getVerticesData("position")?.[0],
        };
    });
    expect(result).toEqual({ parent: "Rig", rest: 5, bind: 2, firstPosition: 7 });
});

test("loading real USD batches point instancers into thin instances", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);
    await dropBinaryFile(page, `${__dirname}/../../babylonServer/public/babylonUsdImporter/testAssets/point-instancer.usda`, "point-instancer.usda");

    const scene = await getSandboxScene(page);
    const result = await scene.evaluate((loadedScene) => {
        const mesh = loadedScene.meshes.find((candidate) => candidate.hasThinInstances);
        return {
            meshes: loadedScene.meshes.length,
            classicInstances: loadedScene.meshes.filter((candidate) => candidate.isAnInstance).length,
            thinInstances: mesh && "thinInstanceCount" in mesh ? (mesh as import("core/Meshes/mesh").Mesh).thinInstanceCount : 0,
            translations:
                mesh && "thinInstanceGetWorldMatrices" in mesh ? (mesh as import("core/Meshes/mesh").Mesh).thinInstanceGetWorldMatrices().map((matrix) => matrix.m[12]) : [],
        };
    });
    expect(result).toEqual({ meshes: 1, classicInstances: 0, thinInstances: 2, translations: [11, 31] });
});

test("loading real USD resolves morph targets and animated in-betweens", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);
    await dropBinaryFile(page, `${__dirname}/../../babylonServer/public/babylonUsdImporter/testAssets/morph-targets.usda`, "morph-targets.usda");

    const scene = await getSandboxScene(page);
    const result = await scene.evaluate((loadedScene) => {
        const manager = loadedScene.morphTargetManagers[0];
        const group = loadedScene.animationGroups[0];
        group.play(true);
        group.pause();
        group.goToFrame(12);
        const targets = Array.from({ length: manager.numTargets }, (_, index) => manager.getTarget(index));
        return {
            targetCount: manager.numTargets,
            influenceTracks: group.targetedAnimations.filter((entry) => entry.animation.targetProperty === "influence").length,
            halfInfluence: targets.find((target) => target.name.includes("inbetweens:half"))?.influence,
            smileInfluence: targets.find((target) => target.name === "Smile")?.influence,
            blinkInfluence: targets.find((target) => target.name === "Blink")?.influence,
            optimizeInfluencers: manager.optimizeInfluencers,
            maxInfluencers: manager.numMaxInfluencers,
        };
    });
    expect(result).toMatchObject({
        targetCount: 3,
        influenceTracks: 3,
        halfInfluence: 1,
        smileInfluence: 0,
        optimizeInfluencers: true,
        maxInfluencers: 0,
    });
    expect(result.blinkInfluence).toBeCloseTo(0.2);
});

test("dropping a composed USD folder preserves paths and allows root selection", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);

    await dropTextFiles(page, [
        {
            name: "Main.usda",
            path: "Package/Main.usda",
            contents: `#usda 1.0
(
    defaultPrim = "World"
    metersPerUnit = 1
    upAxis = "Y"
)
def Xform "World"
{
    def Xform "ReferencedModel" (
        prepend references = @./Layers/Geometry.usda@
    )
    {
    }
}
`,
        },
        {
            name: "Geometry.usda",
            path: "Package/Layers/Geometry.usda",
            contents: `#usda 1.0
(
    defaultPrim = "ReferencedModel"
)
def Xform "ReferencedModel"
{
    def Sphere "NestedSphere"
    {
        double radius = 1
    }
}
`,
        },
    ]);

    await expect(page.locator("#usdRootSelectionPrompt")).toBeVisible();
    await page.locator("#usdRootSelectionPrompt .prompt-file-list button", { hasText: "Package/Main.usda" }).click();

    const scene = await getSandboxScene(page);
    await expect.poll(async () => await scene.evaluate((loadedScene) => loadedScene.meshes.some((mesh) => mesh.name === "NestedSphere"))).toBe(true);
});

test("canceling USD root selection does not replace the current scene", async ({ page }) => {
    test.setTimeout(60000);
    await page.goto(url, { waitUntil: "load" });
    await waitForSandboxReady(page);

    await dropTextFiles(page, [
        {
            name: "current.usda",
            path: "current.usda",
            contents: `#usda 1.0
def Xform "World"
{
    def Cube "CurrentCube"
    {
    }
}
`,
        },
    ]);
    const currentScene = await getSandboxScene(page);
    await expect.poll(async () => await currentScene.evaluate((scene) => scene.meshes.some((mesh) => mesh.name === "CurrentCube"))).toBe(true);

    await dropTextFiles(page, [
        {
            name: "First.usda",
            path: "Package/First.usda",
            contents: `#usda 1.0
def Sphere "FirstSphere"
{
}
`,
        },
        {
            name: "Second.usda",
            path: "Package/Second.usda",
            contents: `#usda 1.0
def Sphere "SecondSphere"
{
}
`,
        },
    ]);

    await expect(page.locator("#usdRootSelectionPrompt")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("#usdRootSelectionPrompt")).toBeHidden();
    await page.keyboard.press("r");
    await page.waitForTimeout(500);

    expect(await currentScene.evaluate((scene) => scene.meshes.map((mesh) => mesh.name))).toContain("CurrentCube");
    expect(await currentScene.evaluate((scene) => scene.meshes.some((mesh) => mesh.name === "FirstSphere" || mesh.name === "SecondSphere"))).toBe(false);
});

test("loading a model using query parameters", async ({ page }) => {
    await page.goto(url + (snapshot ? "&" : "?") + "assetUrl=https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/main/2.0/Box/glTF-Binary/Box.glb", {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });
    await waitForSandboxLoad(page);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    // check snapshot of the page
    await expect(page).toHaveScreenshot({ maxDiffPixels: 3000 });
});

test("selecting the default camera after loading a camera from query parameters", async ({ page }) => {
    const camerasUrl = "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Cameras/glTF/Cameras.gltf";
    const query = [`assetUrl=${camerasUrl}`, "camera=0"].join("&");

    await page.goto(url + (snapshot ? "&" : "?") + query, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });
    await waitForSandboxReady(page);
    await waitForSandboxLoad(page);

    const scene = await getSandboxScene(page);
    await scene.evaluate((scene) => {
        const defaultCamera = scene.cameras.find((camera) => camera.name === "default camera") as ArcRotateCamera | undefined;
        if (!defaultCamera) {
            throw new Error("The default camera was not found");
        }
        defaultCamera.panningSensibility = 0;
        defaultCamera.speed = 0;
    });

    await page.getByTitle("Select camera").click();
    await page.locator(".dropup-content-line", { hasText: "default camera" }).click();
    await page.getByTitle("Select camera").click();

    await expect(page.locator(".dropup-content-line", { hasText: "default camera" }).locator("div")).toHaveCSS("opacity", "1");
    await expect
        .poll(() =>
            scene.evaluate((scene) => {
                const camera = scene.activeCamera as ArcRotateCamera;
                const skybox = scene.getMeshByName("hdrSkyBox");
                const skyboxExtent = skybox?.getBoundingInfo().boundingBox.extendSizeWorld.z;
                return (
                    camera.name === "default camera" &&
                    Math.abs(camera.panningSensibility - 5000 / camera.radius) < 0.001 &&
                    Math.abs(camera.speed - camera.radius * 0.2) < 0.001 &&
                    skyboxExtent !== undefined &&
                    Math.abs(skyboxExtent - (camera.maxZ - camera.minZ) / 4) < 0.001 &&
                    camera.upperRadiusLimit !== null &&
                    skyboxExtent > camera.upperRadiusLimit &&
                    camera.keysUp.includes(87) &&
                    camera.keysDown.includes(83) &&
                    camera.keysLeft.includes(65) &&
                    camera.keysRight.includes(68)
                );
            })
        )
        .toBe(true);
});

test("moving a free camera loaded from query parameters", async ({ page }) => {
    const camerasUrl = "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Cameras/glTF/Cameras.gltf";
    const query = [`assetUrl=${camerasUrl}`, "camera=0"].join("&");

    await page.goto(url + (snapshot ? "&" : "?") + query, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });
    await waitForSandboxReady(page);
    await waitForSandboxLoad(page);
    await page.waitForLoadState("networkidle");

    const canvas = page.locator("#renderCanvas");
    const scene = await getSandboxScene(page);
    const getActiveCameraPosition = () => scene.evaluate((scene) => scene.activeCamera!.position.asArray());
    const cameraSpeeds = await scene.evaluate((scene) => {
        const activeCamera = scene.activeCamera as FreeCamera;
        const defaultCamera = scene.cameras.find((camera) => camera.name === "default camera") as ArcRotateCamera | undefined;
        if (!defaultCamera) {
            throw new Error("The default camera was not found");
        }
        return { active: activeCamera.speed, sceneRelative: defaultCamera.speed };
    });

    expect(cameraSpeeds.sceneRelative).not.toBeCloseTo(2);
    expect(cameraSpeeds.active).toBeCloseTo(cameraSpeeds.sceneRelative);
    const before = await getActiveCameraPosition();
    await canvas.click({ force: true });
    await page.keyboard.down("w");
    await expect
        .poll(async () => {
            const position = await getActiveCameraPosition();
            return position.every(Number.isFinite) && position.some((value, index) => value !== before[index]);
        })
        .toBe(true);
    await page.keyboard.up("w");
});

test("inspector is opened when clicking on the button", async ({ page }) => {
    await page.goto(url + (snapshot ? "&" : "?") + "assetUrl=https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/main/2.0/Box/glTF-Binary/Box.glb", {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });

    await waitForSandboxLoad(page);
    await page.waitForLoadState("networkidle");

    // click the "Inspector" button
    await page.getByTitle("Display inspector").click();
    await expect(page.locator("#babylon-inspector-container")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // check snapshot of the page
    await expect(page).toHaveScreenshot({ maxDiffPixels: 15000 });
});

test("inspector adapts to narrow, short, and fractional container sizes without collapsing content-sized hosts", async ({ page }) => {
    await page.goto(url + (snapshot ? "&" : "?") + "assetUrl=https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Models/main/2.0/Box/glTF-Binary/Box.glb", {
        waitUntil: "load",
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    await waitForSandboxLoad(page);
    await page.waitForLoadState("networkidle");

    await page.getByTitle("Display inspector").click();
    const inspectorHost = page.locator("#babylon-inspector-container");
    await expect(inspectorHost).toBeVisible();
    // Wait for both side panes to mount inside the shell before measuring DOM geometry.
    await expect(inspectorHost.getByText("Scene Explorer")).toBeVisible();
    await expect(inspectorHost.getByText("Properties")).toBeVisible();

    // Dismiss the first-run Extensions teaching popover if visible so tab controls are unobstructed.
    const dismissPopoverButton = page.locator(".fui-TeachingPopoverHeader__dismissButton");
    if (await dismissPopoverButton.isVisible().catch(() => false)) {
        await dismissPopoverButton.click();
    }

    // Dock a second right-hand pane to the bottom so the vertical split slider divider is rendered.
    const statsTab = inspectorHost.locator('[role="radio"][value="Statistics"]');
    await expect(statsTab).toBeVisible();
    await statsTab.click();
    await expect(inspectorHost.getByText("Statistics")).toBeVisible();
    await inspectorHost.getByText("Statistics").locator("..").locator("button").click();
    await page.getByRole("menuitem", { name: "Bottom Right" }).click();
    const verticalSlider = inspectorHost.getByRole("slider", { name: "Resize side pane height" });
    await expect(verticalSlider).toBeVisible();

    const setHostBox = async (w: number, h: number) => {
        await page.evaluate(
            ({ width, height }) => {
                const root = document.getElementById("babylon-inspector-container")!;
                root.style.inset = "auto";
                root.style.top = "0";
                root.style.left = "0";
                root.style.width = `${width}px`;
                root.style.height = `${height}px`;
            },
            { width: w, height: h }
        );
    };

    const origHostStyles = await page.evaluate(() => {
        const root = document.getElementById("babylon-inspector-container")!;
        return { inset: root.style.inset, width: root.style.width, height: root.style.height, position: root.style.position, containerType: root.style.containerType };
    });

    const result = await page.evaluate(() => {
        const root = document.getElementById("babylon-inspector-container")!;
        const mainView = root.querySelector(".fui-FluentProvider > div") as HTMLElement;
        const vcc = mainView.children[0] as HTMLElement;
        const [left, center, right] = Array.from(vcc.children) as HTMLElement[];
        const leftResizer = left.querySelector("[style*='pointer-events']") as HTMLElement;
        const rightDivider = right.querySelector('.fui-Divider[role="slider"][aria-orientation="vertical"]') as HTMLElement;

        const desktop = {
            rootContainerType: getComputedStyle(root).containerType,
            rootContainerName: getComputedStyle(root).containerName,
            mainViewContainerType: getComputedStyle(mainView).containerType,
            leftW: Math.round(left.getBoundingClientRect().width),
            centerW: Math.round(center.getBoundingClientRect().width),
            rightW: Math.round(right.getBoundingClientRect().width),
            resizerDisplay: getComputedStyle(leftResizer).display,
            dividerDisplay: getComputedStyle(rightDivider).display,
            dividerCursor: getComputedStyle(rightDivider).cursor,
        };

        // Measure fractional and responsive container dimensions directly on the sized Inspector host.
        const measureBox = (w: number, h: number) => {
            root.style.inset = "auto";
            root.style.top = "0";
            root.style.left = "0";
            root.style.width = `${w}px`;
            root.style.height = `${h}px`;
            return {
                vccDir: getComputedStyle(vcc).flexDirection,
                leftW: Math.round(left.getBoundingClientRect().width),
                centerW: Math.round(center.getBoundingClientRect().width),
                centerH: Math.round(center.getBoundingClientRect().height),
                rightW: Math.round(right.getBoundingClientRect().width),
                resizerDisplay: getComputedStyle(leftResizer).display,
                dividerDisplay: getComputedStyle(rightDivider).display,
            };
        };

        const fracWidth = measureBox(560.5, 600);
        const fracHeight = measureBox(400, 419.5);
        const portrait = measureBox(560, 600);
        const shortNarrow = measureBox(390, 252);

        const leftInner = left.querySelector("[style*='--shell-pane-width']") as HTMLElement;
        const leftTopBarDiv = leftInner.children[0] as HTMLElement;
        const leftBar = Array.from(leftTopBarDiv.children).find((el) => getComputedStyle(el).overflowX === "auto") as HTMLElement | undefined;
        const leftCollapseBtn = leftTopBarDiv.querySelector('button[aria-label="Hide Side Pane"]') as HTMLElement;
        const leftCollapseRect = leftCollapseBtn.getBoundingClientRect();
        const shortToolbar = {
            collapseVisible: leftCollapseRect.width > 0 && leftCollapseRect.right <= left.getBoundingClientRect().right + 1,
            barScrollable: leftBar ? leftBar.scrollWidth > leftBar.clientWidth : false,
        };

        return { desktop, fracWidth, fracHeight, portrait, shortNarrow, shortToolbar };
    });

    expect(result.desktop.rootContainerType).toBe("size");
    expect(result.desktop.rootContainerName).toBe("babylon-shell");
    expect(result.desktop.mainViewContainerType).toBe("normal");
    expect(result.desktop.leftW).toBe(350);
    expect(result.desktop.rightW).toBe(350);
    expect(result.desktop.resizerDisplay).not.toBe("none");
    expect(result.desktop.dividerDisplay).not.toBe("none");
    expect(result.desktop.dividerCursor).toBe("ns-resize");

    // Fractional sizes must not fall into any breakpoint gap.
    expect(result.fracWidth.vccDir).toBe("row");
    expect(result.fracWidth.centerW).toBeGreaterThan(150);
    expect(result.fracWidth.resizerDisplay).toBe("none");

    expect(result.fracHeight.vccDir).toBe("row");
    expect(result.fracHeight.centerW).toBeGreaterThan(100);
    expect(result.fracHeight.resizerDisplay).toBe("none");

    // Portrait stacks vertically with canvas on top, panes full width, and vertical slider hidden.
    expect(result.portrait.vccDir).toBe("column");
    expect(result.portrait.centerH).toBeGreaterThanOrEqual(250);
    expect(result.portrait.leftW).toBe(560);
    expect(result.portrait.resizerDisplay).toBe("none");
    expect(result.portrait.dividerDisplay).toBe("none");

    // Short narrow embed keeps collapse reachable and toolbar actions scrollable.
    expect(result.shortNarrow.centerW).toBeGreaterThan(100);
    expect(result.shortToolbar.collapseVisible).toBe(true);
    expect(result.shortToolbar.barScrollable).toBe(true);

    // Compact-short clamp (720x450) hides the vertical slider from pointer, keyboard, and assistive technology.
    await setHostBox(720, 450);
    await expect(verticalSlider).toBeHidden();
    await expect(verticalSlider).toHaveCount(0);
    const shortClampFocusable = await page.evaluate(() => {
        const slider = document.querySelector('#babylon-inspector-container .fui-Divider[role="slider"][aria-orientation="vertical"]') as HTMLElement;
        slider.focus();
        return document.activeElement === slider;
    });
    expect(shortClampFocusable).toBe(false);

    // Taller compact layout (720x650) exposes the vertical slider and keeps it operable via keyboard and pointer.
    await setHostBox(720, 650);
    await expect(verticalSlider).toBeVisible();
    await expect(verticalSlider).toHaveCount(1);
    const beforeResizeHeight = await page.evaluate(() => {
        const bottomPane = document.querySelector("#babylon-inspector-container [style*='--shell-bottom-pane-height']") as HTMLElement;
        return Math.round(bottomPane.getBoundingClientRect().height);
    });
    await verticalSlider.focus();
    await expect(verticalSlider).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect
        .poll(async () => {
            return await page.evaluate(() => {
                const bottomPane = document.querySelector("#babylon-inspector-container [style*='--shell-bottom-pane-height']") as HTMLElement;
                return Math.round(bottomPane.getBoundingClientRect().height);
            });
        })
        .toBeGreaterThan(beforeResizeHeight);
    const afterKeyboardHeight = await page.evaluate(() => {
        const bottomPane = document.querySelector("#babylon-inspector-container [style*='--shell-bottom-pane-height']") as HTMLElement;
        return Math.round(bottomPane.getBoundingClientRect().height);
    });
    const sliderBox = await verticalSlider.boundingBox();
    expect(sliderBox).not.toBeNull();
    await page.mouse.move(sliderBox!.x + sliderBox!.width / 2, sliderBox!.y + sliderBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox!.x + sliderBox!.width / 2, sliderBox!.y + sliderBox!.height / 2 - 20, { steps: 4 });
    await page.mouse.up();
    await expect
        .poll(async () => {
            return await page.evaluate(() => {
                const bottomPane = document.querySelector("#babylon-inspector-container [style*='--shell-bottom-pane-height']") as HTMLElement;
                return Math.round(bottomPane.getBoundingClientRect().height);
            });
        })
        .toBeGreaterThan(afterKeyboardHeight);

    // At an ultra-narrow short embed (240x252 -> ~79px side panes), the action strip must yield space
    // so both buttons of the right collapse/undock SplitButton remain visible, inside the pane, and clickable.
    await setHostBox(240, 252);
    const rightCollapseSplitButton = inspectorHost.locator(".fui-SplitButton").filter({
        has: inspectorHost.getByRole("button", { name: "Right side pane options" }),
    });
    const rightHideButton = rightCollapseSplitButton.getByRole("button", { name: "Hide Side Pane" });
    const rightOptionsButton = rightCollapseSplitButton.getByRole("button", { name: "Right side pane options" });
    await expect(rightHideButton).toBeVisible();
    await expect(rightOptionsButton).toBeVisible();

    const ultraNarrowSplitMetrics = await page.evaluate(() => {
        const root = document.getElementById("babylon-inspector-container")!;
        const mainView = root.querySelector(".fui-FluentProvider > div") as HTMLElement;
        const vcc = mainView.children[0] as HTMLElement;
        const right = vcc.children[2] as HTMLElement;
        const rightPaneRect = right.getBoundingClientRect();
        const hideBtn = right.querySelector('button[aria-label="Hide Side Pane"]') as HTMLElement;
        const optionsBtn = right.querySelector('button[aria-label="Right side pane options"]') as HTMLElement;
        const splitBtn = hideBtn?.closest(".fui-SplitButton");
        const isHit = (el: HTMLElement) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return Boolean(hit && (el === hit || el.contains(hit)));
        };
        const inPane = (el: HTMLElement) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.left >= rightPaneRect.left - 1 && r.right <= rightPaneRect.right + 1;
        };
        return {
            sameSplitButton: Boolean(splitBtn && splitBtn === optionsBtn?.closest(".fui-SplitButton")),
            hideInPane: Boolean(hideBtn && inPane(hideBtn)),
            optionsInPane: Boolean(optionsBtn && inPane(optionsBtn)),
            hideReachable: Boolean(hideBtn && isHit(hideBtn)),
            optionsReachable: Boolean(optionsBtn && isHit(optionsBtn)),
        };
    });
    expect(ultraNarrowSplitMetrics.sameSplitButton).toBe(true);
    expect(ultraNarrowSplitMetrics.hideInPane).toBe(true);
    expect(ultraNarrowSplitMetrics.optionsInPane).toBe(true);
    expect(ultraNarrowSplitMetrics.hideReachable).toBe(true);
    expect(ultraNarrowSplitMetrics.optionsReachable).toBe(true);

    // Exercise both buttons of the right collapse/undock SplitButton at 240x252.
    await rightOptionsButton.click();
    await expect(page.getByRole("menuitem", { name: "Undock" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: "Undock" })).toBeHidden();
    await rightHideButton.click();
    await expect(rightOptionsButton).toBeHidden();

    // Verify a content-sized auto-height host (no size containment on the host) preserves intrinsic height.
    const autoHeight = await page.evaluate((orig) => {
        const root = document.getElementById("babylon-inspector-container")!;
        const mainView = root.querySelector(".fui-FluentProvider > div") as HTMLElement;
        root.style.position = "static";
        root.style.height = "auto";
        root.style.width = "600px";
        root.style.containerType = "normal";
        const measured = Math.round(mainView.getBoundingClientRect().height);
        root.style.position = orig.position;
        root.style.inset = orig.inset;
        root.style.width = orig.width;
        root.style.height = orig.height;
        root.style.containerType = orig.containerType;
        return measured;
    }, origHostStyles);

    // Content-sized host must keep non-zero intrinsic height.
    expect(autoHeight).toBeGreaterThan(50);
});
