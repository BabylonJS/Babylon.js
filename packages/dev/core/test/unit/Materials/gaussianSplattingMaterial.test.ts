import { AssetContainer } from "core/assetContainer";
import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { AnaglyphArcRotateCamera } from "core/Cameras/Stereoscopic/anaglyphArcRotateCamera";
import { StereoscopicArcRotateCamera } from "core/Cameras/Stereoscopic/stereoscopicArcRotateCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PointLight } from "core/Lights/pointLight";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { type ShadowLight } from "core/Lights/shadowLight";
import { SpotLight } from "core/Lights/spotLight";
import { Plane } from "core/Maths/math.plane";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { Effect, type IEffectCreationOptions } from "core/Materials/effect";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { type Material } from "core/Materials/material";
import { type ShaderMaterial } from "core/Materials/shaderMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Lights/Shadows/shadowGeneratorSceneComponent";
import "core/Rendering/depthRendererSceneComponent";

describe("GaussianSplattingMaterial", () => {
    let engine: NullEngine;
    let scene: Scene;
    let material: GaussianSplattingMaterial;
    let effect: Effect;
    let setFloat2: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        engine = new NullEngine({
            renderWidth: 1000,
            renderHeight: 500,
            textureSize: 1024,
        });
        scene = new Scene(engine);
        material = new GaussianSplattingMaterial("material", scene);
        material.setSourceMesh({ covariancesATexture: null } as unknown as GaussianSplattingMesh);

        setFloat2 = vi.fn();
        effect = {
            setFloat2,
            setFloat: vi.fn(),
            setFloat3: vi.fn(),
        } as unknown as Effect;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // Binds the material like the draw of a camera does: with the viewport and the matrices of the camera
    const bindForCamera = (camera: Camera) => {
        scene.activeCamera = camera;
        engine.setViewport(camera.viewport);
        scene.updateTransformMatrix();
        GaussianSplattingMaterial.BindEffect({ material } as unknown as Mesh, effect, scene);
    };

    it("derives each focal axis from the projection matrix in horizontal fixed-FOV mode", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        camera.fov = 0.8;
        camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;

        bindForCamera(camera);

        const projection = camera.getProjectionMatrix();
        const expectedFocal = engine.getRenderWidth() / 2 / Math.tan(camera.fov / 2);
        expect(setFloat2).toHaveBeenCalledWith("focal", expect.closeTo(expectedFocal, 4), expect.closeTo(expectedFocal, 4));
        expect(projection.m[0]).not.toBe(projection.m[5]);
    });

    it("binds default viewport and focal values without an active camera", () => {
        GaussianSplattingMaterial.BindEffect({ material } as unknown as Mesh, effect, scene);

        expect(setFloat2).toHaveBeenCalledWith("invViewport", 1 / engine.getRenderWidth(), 1 / engine.getRenderHeight());
        expect(setFloat2).toHaveBeenCalledWith("focal", 1000, 1000);
    });

    it("derives focal axes from an orthographic projection", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        camera.orthoLeft = -4;
        camera.orthoRight = 4;
        camera.orthoBottom = -2;
        camera.orthoTop = 2;

        bindForCamera(camera);

        expect(setFloat2).toHaveBeenCalledWith("focal", 125, 125);
    });

    it("uses the camera currently rendered by a multi-camera scene", () => {
        const leftCamera = new FreeCamera("left", Vector3.Zero(), scene);
        leftCamera.fov = 0.8;
        leftCamera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
        leftCamera.viewport.width = 0.4;

        const rightCamera = new FreeCamera("right", Vector3.Zero(), scene);
        rightCamera.fov = 1.2;
        rightCamera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
        rightCamera.viewport.x = 0.4;
        rightCamera.viewport.width = 0.6;
        scene.activeCameras = [leftCamera, rightCamera];

        for (const camera of scene.activeCameras!) {
            bindForCamera(camera);
        }

        const leftFocal = (engine.getRenderWidth() * leftCamera.viewport.width) / 2 / Math.tan(leftCamera.fov / 2);
        const rightFocal = (engine.getRenderWidth() * rightCamera.viewport.width) / 2 / Math.tan(rightCamera.fov / 2);
        expect(setFloat2).toHaveBeenCalledWith("focal", expect.closeTo(leftFocal, 4), expect.closeTo(leftFocal, 4));
        expect(setFloat2).toHaveBeenCalledWith("focal", expect.closeTo(rightFocal, 4), expect.closeTo(rightFocal, 4));
    });

    it("keeps focal axes square for a side-by-side rig camera", () => {
        const rigParent = new FreeCamera("rigParent", Vector3.Zero(), scene);
        const rigCamera = new FreeCamera("rigCamera", Vector3.Zero(), scene);
        const secondRigCamera = new FreeCamera("secondRigCamera", Vector3.Zero(), scene);
        rigCamera.fov = 0.8;
        rigCamera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
        rigCamera.viewport.width = 0.5;
        rigCamera.rigParent = rigParent;
        secondRigCamera.rigParent = rigParent;
        rigParent._rigCameras.push(rigCamera, secondRigCamera);

        bindForCamera(rigCamera);

        const eyeWidth = engine.getRenderWidth() * rigCamera.viewport.width;
        const expectedFocal = eyeWidth / 2 / Math.tan(rigCamera.fov / 2);
        expect(setFloat2).toHaveBeenCalledWith("invViewport", 1 / eyeWidth, 1 / engine.getRenderHeight());
        expect(setFloat2).toHaveBeenCalledWith("focal", expect.closeTo(expectedFocal, 4), expect.closeTo(expectedFocal, 4));
    });
});

describe("GaussianSplattingMaterial size in pixels", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;
    let bound: { size: number[]; viewport: number[]; focal: number[]; projectionFocal: number[] }[];

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 640, renderHeight: 320, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        mesh = new GaussianSplattingMesh("splats", null, scene);
        // No sort worker in Node.
        mesh.disableDepthSort = true;
        const splat = new ArrayBuffer(32);
        new Float32Array(splat).fill(0.1, 3, 6);
        new Uint8Array(splat).fill(255, 24);
        mesh.updateData(splat);

        // For each draw of the splats: the values that are bound, next to those of the viewport and the projection that are set
        bound = [];
        const setFloat2 = Effect.prototype.setFloat2;
        vi.spyOn(Effect.prototype, "setFloat2").mockImplementation(function (this: Effect, name, x, y) {
            const { width, height } = engine._getViewportInFragmentCoordinates();
            if (name === "invViewport") {
                const projection = Matrix.Invert(scene.getViewMatrix()).multiply(scene.getTransformMatrix());
                bound.push({ size: [1 / x, 1 / y], viewport: [width, height], focal: [], projectionFocal: [(width * projection.m[0]) / 2, (height * projection.m[5]) / 2] });
            } else if (name === "focal") {
                bound[bound.length - 1].focal = [x, y];
            }
            return setFloat2.call(this, name, x, y);
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createCamera = (viewport?: Viewport) => {
        const camera = new ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2, 3, Vector3.Zero(), scene);
        if (viewport) {
            camera.viewport = viewport;
        }
        return camera;
    };

    // Renders a frame, and returns what each draw of the splats binds: the size, and the focal length as a multiple of the right one
    const drawAsync = async () => {
        await scene.whenReadyAsync();
        scene.render();
        bound.length = 0;
        scene.render();
        return bound.map(({ size, viewport, focal, projectionFocal }) => ({ viewport, size, focal: focal.map((value, axis) => value / projectionFocal[axis]) }));
    };

    // A draw that binds the size and the projection it is drawn with
    const rightDraw = (width: number, height: number) => ({
        viewport: [width, height],
        size: [expect.closeTo(width, 4), expect.closeTo(height, 4)],
        focal: [expect.closeTo(1, 4), expect.closeTo(1, 4)],
    });

    it("is the one of the viewport of a camera that draws to the canvas", async () => {
        scene.activeCameras = [createCamera(new Viewport(0, 0, 0.5, 1)), createCamera(new Viewport(0.5, 0, 0.25, 0.5))];

        expect(await drawAsync()).toEqual([rightDraw(320, 320), rightDraw(160, 160)]);
    });

    it.each([
        ["as large as its viewport", true, 320],
        ["as large as the canvas", false, 640],
    ])("is the one of the texture that a post-process fills, %s", async (_name, adaptScaleToCurrentViewport, width) => {
        const camera = createCamera(new Viewport(0.5, 0, 0.5, 1));
        new PassPostProcess("pass", 1, camera).adaptScaleToCurrentViewport = adaptScaleToCurrentViewport;
        scene.activeCamera = camera;

        expect(await drawAsync()).toEqual([rightDraw(width, 320)]);
    });

    it("is the one of the depth map of a camera with a viewport", async () => {
        const camera = createCamera(new Viewport(0, 0, 0.5, 1));
        scene.activeCamera = camera;
        scene.enableDepthRenderer(camera);

        expect(await drawAsync()).toEqual([rightDraw(640, 320), rightDraw(320, 320)]);
    });

    it.each<[string, () => Camera, number, number]>([
        ["side by side", () => new StereoscopicArcRotateCamera("stereo", 0, 1, 3, Vector3.Zero(), 0.05, true, scene), 320, 320],
        ["over and under", () => new StereoscopicArcRotateCamera("stereo", 0, 1, 3, Vector3.Zero(), 0.05, false, scene), 640, 160],
        ["in an anaglyph", () => new AnaglyphArcRotateCamera("stereo", 0, 1, 3, Vector3.Zero(), 0.05, scene), 640, 320],
    ])("is the one of each eye of a stereo camera, %s", async (_name, createStereoCamera, width, height) => {
        scene.activeCamera = createStereoCamera();

        expect(await drawAsync()).toEqual([rightDraw(width, height), rightDraw(width, height)]);
    });

    it.each<[string, () => ShadowLight]>([
        [
            "directional",
            () => {
                const light = new DirectionalLight("light", Vector3.Forward(), scene);
                light.shadowFrustumSize = 4;
                return light;
            },
        ],
        ["spot", () => new SpotLight("light", new Vector3(0, 0, -4), Vector3.Forward(), 1, 1, scene)],
        ["point", () => new PointLight("light", new Vector3(0, 0, -4), scene)],
    ])("comes from the shadow map and the %s light in a shadow map, whatever the camera is", async (_name, createLight) => {
        const camera = createCamera();
        scene.activeCamera = camera;
        const light = createLight();
        light.shadowMinZ = 1;
        light.shadowMaxZ = 20;
        const shadowGenerator = new ShadowGenerator(256, light);
        shadowGenerator.setTransparencyShadow(true);
        shadowGenerator.addShadowCaster(mesh);

        expect(await drawAsync()).toEqual([rightDraw(256, 256), rightDraw(640, 320)]);
        const shadowDraw = bound[0];

        camera.fov = 0.4;
        camera.viewport = new Viewport(0, 0, 0.5, 0.5);
        expect(await drawAsync()).toEqual([rightDraw(256, 256), rightDraw(320, 160)]);
        expect(bound[0]).toEqual(shadowDraw);
    });

    it("leaves the projection of the scene alone while a post-process is filled", async () => {
        const camera = createCamera(new Viewport(0.5, 0, 0.5, 1));
        new PassPostProcess("pass", 1, camera).adaptScaleToCurrentViewport = true;
        scene.activeCamera = camera;
        await scene.whenReadyAsync();
        scene.render();

        // Sprites and particles are drawn with this matrix after the splats
        let before: number[] = [];
        let after: number[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => (before = Array.from(scene.getProjectionMatrix().m)));
        scene.onAfterDrawPhaseObservable.add(() => (after = Array.from(scene.getProjectionMatrix().m)));
        scene.render();

        expect(before.length).toBe(16);
        expect(after).toEqual(before);
    });
});

describe("GaussianSplattingMaterial compensation", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;

    const createSplatData = (count: number) => {
        const data = new ArrayBuffer(count * 32);
        const floats = new Float32Array(data);
        const bytes = new Uint8Array(data);
        for (let i = 0; i < count; i++) {
            floats[i * 8 + 0] = i;
            floats[i * 8 + 3] = 0.5;
            floats[i * 8 + 4] = 0.5;
            floats[i * 8 + 5] = 0.5;
            bytes.fill(255, i * 32 + 24, i * 32 + 28);
            bytes.fill(128, i * 32 + 29, i * 32 + 32);
        }
        return data;
    };

    // Runs isReadyForSubMesh like a render would and reports whether the effect has COMPENSATION.
    const isCompensationCompiledAsync = async () => {
        const material = mesh.material!;
        const subMesh = mesh.subMeshes[0];
        scene.incrementRenderId();
        material.isReadyForSubMesh(mesh, subMesh);
        await subMesh.effect!.whenCompiledAsync();
        scene.incrementRenderId();
        expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true);
        return subMesh.effect!.defines.includes("#define COMPENSATION");
    };

    beforeEach(() => {
        engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        scene = new Scene(engine);
        scene.activeCamera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        mesh = new GaussianSplattingMesh("gs", null, scene);
        // No sort worker in Node.
        mesh.disableDepthSort = true;
        mesh.updateData(createSplatData(4));
    });

    afterEach(() => {
        GaussianSplattingMaterial.Compensation = false;
        scene.dispose();
        engine.dispose();
    });

    it("recompiles when compensation is turned on and back off", async () => {
        const material = mesh.material as GaussianSplattingMaterial;
        expect(await isCompensationCompiledAsync()).toBe(false);

        material.compensation = true;
        expect(await isCompensationCompiledAsync()).toBe(true);

        material.compensation = false;
        expect(await isCompensationCompiledAsync()).toBe(false);
    });

    it("keeps the pending rebuild when the same value is assigned twice before rendering", async () => {
        const material = mesh.material as GaussianSplattingMaterial;
        expect(await isCompensationCompiledAsync()).toBe(false);

        material.compensation = true;
        material.compensation = true;
        expect(await isCompensationCompiledAsync()).toBe(true);

        material.compensation = false;
        material.compensation = false;
        expect(await isCompensationCompiledAsync()).toBe(false);
    });

    it("lets a material turn compensation off when the static default is on", async () => {
        GaussianSplattingMaterial.Compensation = true;
        mesh = new GaussianSplattingMesh("gsDefaultOn", null, scene);
        mesh.disableDepthSort = true;
        mesh.updateData(createSplatData(4));
        (mesh.material as GaussianSplattingMaterial).compensation = false;

        expect(await isCompensationCompiledAsync()).toBe(false);
    });
});

describe("GaussianSplattingMaterial shared attributes", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;

    const createSplatData = (count: number) => {
        const data = new ArrayBuffer(count * 32);
        const floats = new Float32Array(data);
        const bytes = new Uint8Array(data);
        for (let i = 0; i < count; i++) {
            floats[i * 8 + 0] = i;
            floats[i * 8 + 3] = 0.5;
            floats[i * 8 + 4] = 0.5;
            floats[i * 8 + 5] = 0.5;
            bytes.fill(255, i * 32 + 24, i * 32 + 28);
            bytes.fill(128, i * 32 + 29, i * 32 + 32);
        }
        return data;
    };

    const getSharedAttribs = () => (GaussianSplattingMaterial as unknown as { _Attribs: string[] })._Attribs;

    // Dirties the defines and runs isReadyForSubMesh like a render would.
    const dirtyAndPrepare = () => {
        const material = mesh.material!;
        const subMesh = mesh.subMeshes[0];
        mesh._markSubMeshesAsLightDirty();
        scene.incrementRenderId();
        material.isReadyForSubMesh(mesh, subMesh, true);
        expect(subMesh.effect).toBeTruthy();
    };

    beforeEach(() => {
        engine = new NullEngine();
        (engine.getCaps() as { maxVertexUniformVectors: number }).maxVertexUniformVectors = 256;
        scene = new Scene(engine);
        scene.activeCamera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        mesh = new GaussianSplattingMesh("gs", null, scene);
        // No sort worker in Node.
        mesh.disableDepthSort = true;
        mesh.updateData(createSplatData(4));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("does not grow the shared attribute list when the defines are dirtied repeatedly", async () => {
        dirtyAndPrepare();
        const expected = getSharedAttribs().slice();

        for (let i = 0; i < 10; i++) {
            dirtyAndPrepare();
        }

        expect(getSharedAttribs()).toEqual(expected);
        expect(getSharedAttribs()).not.toContain("world0");
        await mesh.subMeshes[0].effect!.whenCompiledAsync();
    });

    it("gives the depth rendering material its own attribute list", async () => {
        const material = mesh.material as GaussianSplattingMaterial;
        const depthMaterial = material.makeDepthRenderingMaterial(scene, ShaderLanguage.GLSL);
        const initialLength = depthMaterial.options.attributes.length;

        for (let i = 0; i < 10; i++) {
            dirtyAndPrepare();
        }

        expect(depthMaterial.options.attributes).not.toBe(getSharedAttribs());
        expect(depthMaterial.options.attributes.length).toBe(initialLength);
        await mesh.subMeshes[0].effect!.whenCompiledAsync();
    });

    it("gives the voxel rendering material its own attribute list", () => {
        const material = mesh.material as GaussianSplattingMaterial;
        const voxelMaterial = material.makeVoxelRenderingMaterial(scene, ShaderLanguage.GLSL, 8);

        expect(voxelMaterial.options.attributes).not.toBe(getSharedAttribs());
        expect(voxelMaterial.options.attributes).toEqual(getSharedAttribs());
    });

    it("gives the shadow depth wrapper's material its own attribute list", () => {
        const wrapper = GaussianSplattingMaterial["_MakeGaussianSplattingShadowDepthWrapper"](scene, ShaderLanguage.GLSL);
        const shadowMaterial = wrapper.baseMaterial as ShaderMaterial;

        expect(shadowMaterial.options.attributes).not.toBe(getSharedAttribs());
        expect(shadowMaterial.options.attributes).toEqual(getSharedAttribs());
    });

    it("does not grow the shared uniform lists when the depth material uses vertex pulling", () => {
        const sharedUniforms = GaussianSplattingMaterial["_Uniforms"];
        const sharedUniformsSnapshot = sharedUniforms.slice();
        const material = mesh.material as GaussianSplattingMaterial;
        const depthMaterial = material.makeDepthRenderingMaterial(scene, ShaderLanguage.GLSL);
        depthMaterial.useVertexPulling = true;
        const createEffect = vi.spyOn(engine, "createEffect");

        // The splat mesh has no geometry, so use a regular mesh to reach the vertex pulling path.
        const box = CreateBox("box", {}, scene);

        for (let i = 0; i < 10; i++) {
            depthMaterial.isReady(box);
        }

        expect(sharedUniforms).toEqual(sharedUniformsSnapshot);
        expect(depthMaterial.options.uniforms).not.toContain("vp_position_info");
        const options = createEffect.mock.calls[0][1] as IEffectCreationOptions;
        expect(options.uniformsNames).toContain("vp_position_info");
    });
});

describe("GaussianSplattingMaterial depth clip planes", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        mesh = new GaussianSplattingMesh("gs", null, scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const makeDepthMaterial = (shaderLanguage: ShaderLanguage) => (mesh.material as GaussianSplattingMaterial).makeDepthRenderingMaterial(scene, shaderLanguage);
    const makeShadowDepthMaterial = (shaderLanguage: ShaderLanguage) =>
        GaussianSplattingMaterial["_MakeGaussianSplattingShadowDepthWrapper"](scene, shaderLanguage).baseMaterial as ShaderMaterial;

    it.each([
        ["depth material in GLSL", makeDepthMaterial, ShaderLanguage.GLSL],
        ["depth material in WGSL", makeDepthMaterial, ShaderLanguage.WGSL],
        ["shadow depth material in GLSL", makeShadowDepthMaterial, ShaderLanguage.GLSL],
        ["shadow depth material in WGSL", makeShadowDepthMaterial, ShaderLanguage.WGSL],
    ])("clips the %s with the planes of the scene", async (_name, makeMaterial, shaderLanguage) => {
        const material = makeMaterial(shaderLanguage);
        material.isReady(mesh);
        expect(material._getDrawWrapper().effect!.defines).not.toContain("CLIPPLANE");

        scene.clipPlane = new Plane(1, 0, 0, 0);
        scene.clipPlane3 = new Plane(0, 1, 0, 0);
        material.isReady(mesh);
        const effect = material._getDrawWrapper().effect!;
        await effect.whenCompiledAsync();

        const defines = effect.defines.split("\n");
        expect(defines).toContain("#define CLIPPLANE");
        expect(defines).not.toContain("#define CLIPPLANE2");
        expect(defines).toContain("#define CLIPPLANE3");
        expect(effect.getUniformNames()).toEqual(expect.arrayContaining(["vClipPlane", "vClipPlane3"]));
        // The null engine resolves the includes of the shaders, not their conditions
        expect(effect.vertexSourceCode).toMatch(/fClipDistance3\s*=\s*dot\(worldPos,\s*(uniforms\.)?vClipPlane3\)/);
        expect(effect.fragmentSourceCode).toMatch(/fClipDistance3\s*>\s*0\.0\)\s*{\s*discard;/);
    });

    it.each([
        ["depth material", makeDepthMaterial],
        ["shadow depth material", makeShadowDepthMaterial],
    ])("clips the %s with the planes of the splat material before those of the scene", (_name, makeMaterial) => {
        const material = makeMaterial(ShaderLanguage.GLSL);
        scene.clipPlane = new Plane(1, 0, 0, 1);
        scene.clipPlane2 = new Plane(1, 0, 0, 2);
        mesh.material!.clipPlane = new Plane(0, 1, 0, 3);
        mesh.material!.clipPlane3 = new Plane(0, 1, 0, 4);
        material.isReady(mesh);
        const effect = material._getDrawWrapper().effect!;
        const setFloat4 = vi.spyOn(effect, "setFloat4");
        scene.setTransformMatrix(Matrix.Identity(), Matrix.Identity());
        material.bind(Matrix.Identity(), mesh, effect);

        expect(setFloat4.mock.calls.filter(([name]) => name.startsWith("vClipPlane"))).toEqual([
            ["vClipPlane", 0, 1, 0, 3],
            ["vClipPlane2", 1, 0, 0, 2],
            ["vClipPlane3", 0, 1, 0, 4],
        ]);

        mesh.material!.clipPlane = null;
        mesh.material!.clipPlane3 = null;
        material.isReady(mesh);
        expect(material._getDrawWrapper().effect!.defines).not.toContain("CLIPPLANE3");
    });
});

describe("GaussianSplattingMaterial shadow depth material", () => {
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

    const materialNames = () => scene.materials.map((material) => material.name).sort();

    it("leaves the scene when the material is disposed, also with its mesh", () => {
        const material = new GaussianSplattingMaterial("material", scene);
        const clone = material.clone("clone");
        const mesh = new GaussianSplattingMesh("splats", null, scene);

        material.dispose();
        expect(materialNames()).toEqual(["clone", "gaussianSplattingDepth", "gaussianSplattingDepth", "splats_material"]);

        clone.dispose();
        mesh.dispose();
        expect(materialNames()).toEqual([]);
    });

    it("is disposed once, when the material is disposed twice", () => {
        const material = new GaussianSplattingMaterial("material", scene);
        const wrapper = material.shadowDepthWrapper!;
        const disposeWrapper = vi.spyOn(wrapper, "dispose");
        const disposeBaseMaterial = vi.spyOn(wrapper.baseMaterial, "dispose");

        material.dispose();
        material.dispose();

        expect(disposeWrapper).toHaveBeenCalledTimes(1);
        expect(disposeBaseMaterial).toHaveBeenCalledTimes(1);
    });

    it("is disposed without a wrapper that replaced it", () => {
        const material = new GaussianSplattingMaterial("material", scene);
        const other = new GaussianSplattingMaterial("other", scene);
        const wrapper = other.shadowDepthWrapper!;
        const disposeWrapper = vi.spyOn(wrapper, "dispose");
        material.shadowDepthWrapper = wrapper;

        material.dispose();

        expect(disposeWrapper).not.toHaveBeenCalled();
        expect(materialNames()).toEqual(["gaussianSplattingDepth", "other"]);
        expect(scene.materials).toContain(wrapper.baseMaterial);
    });

    it("is kept until the last material that uses its wrapper is disposed", () => {
        // Like the materials of a loaded asset container, these are not in the materials of the scene
        scene._executeWithBlockedEntityCollection(true, () => {
            const material = new GaussianSplattingMaterial("material", scene);
            const wrapper = material.shadowDepthWrapper!;
            const depthMaterial = wrapper.baseMaterial;
            const disposeBaseMaterial = vi.spyOn(depthMaterial, "dispose");
            const first = new GaussianSplattingMaterial("first", scene);
            const second = new GaussianSplattingMaterial("second", scene);
            first.shadowDepthWrapper = wrapper;
            second.shadowDepthWrapper = wrapper;
            // Changes nothing
            second.shadowDepthWrapper = wrapper;

            material.dispose();
            first.dispose();

            expect(disposeBaseMaterial).not.toHaveBeenCalled();
            // What the wrapper needs to build the depth effect, and its base material to bind the splats
            expect(depthMaterial.onEffectCreatedObservable.hasObservers()).toBe(true);
            expect(depthMaterial.onBindObservable.hasObservers()).toBe(true);

            second.dispose();
            expect(disposeBaseMaterial).toHaveBeenCalledTimes(1);
        });
    });

    it("is disposed when the last material that uses its wrapper takes another one", () => {
        const material = new GaussianSplattingMaterial("material", scene);
        const depthMaterial = material.shadowDepthWrapper!.baseMaterial;
        const borrower = new GaussianSplattingMaterial("borrower", scene);
        const ownWrapper = borrower.shadowDepthWrapper;
        borrower.shadowDepthWrapper = material.shadowDepthWrapper;
        material.dispose();
        expect(scene.materials).toContain(depthMaterial);

        borrower.shadowDepthWrapper = ownWrapper;

        expect(scene.materials).not.toContain(depthMaterial);
        expect(materialNames()).toEqual(["borrower", "gaussianSplattingDepth"]);
    });

    it("is released by a material that is disposed while it takes its wrapper", () => {
        const previous = new GaussianSplattingMaterial("previous", scene);
        const material = new GaussianSplattingMaterial("material", scene);
        const borrower = new GaussianSplattingMaterial("borrower", scene);
        borrower.shadowDepthWrapper = previous.shadowDepthWrapper;
        previous.shadowDepthWrapper!.baseMaterial.onDisposeObservable.add(() => borrower.dispose());
        previous.dispose();

        borrower.shadowDepthWrapper = material.shadowDepthWrapper;
        material.dispose();

        expect(materialNames()).toEqual([]);
    });

    it("is kept while the material that created it does not use its wrapper", () => {
        const material = new GaussianSplattingMaterial("material", scene);
        const wrapper = material.shadowDepthWrapper;

        material.shadowDepthWrapper = null;
        expect(materialNames()).toEqual(["gaussianSplattingDepth", "material"]);

        material.shadowDepthWrapper = wrapper;
        material.dispose();
        expect(materialNames()).toEqual([]);
    });

    const starts: [string, (material: Material, depthMaterial: Material) => void][] = [
        ["the material", (material) => material.dispose()],
        ["the depth material", (_, depthMaterial) => depthMaterial.dispose()],
    ];

    it.each(starts)("is removed once, like the material, when its disposal disposes the material, starting with %s", (_, dispose) => {
        const material = new GaussianSplattingMaterial("material", scene);
        const depthMaterial = material.shadowDepthWrapper!.baseMaterial;
        depthMaterial.onDisposeObservable.add(() => material.dispose());
        const removed: Material[] = [];
        scene.onMaterialRemovedObservable.add((removedMaterial) => removed.push(removedMaterial));

        dispose(material, depthMaterial);

        expect(removed).toHaveLength(2);
        expect(new Set(removed)).toEqual(new Set([material, depthMaterial]));
        expect(materialNames()).toEqual([]);
    });

    it.each(starts)("is removed once, like the material, when its removal from the scene disposes the material, starting with %s", (_, dispose) => {
        const material = new GaussianSplattingMaterial("material", scene);
        const depthMaterial = material.shadowDepthWrapper!.baseMaterial;
        const removed: Material[] = [];
        scene.onMaterialRemovedObservable.add((removedMaterial) => {
            removed.push(removedMaterial);
            if (removedMaterial === depthMaterial) {
                material.dispose();
            }
        });

        dispose(material, depthMaterial);

        expect(removed).toHaveLength(2);
        expect(new Set(removed)).toEqual(new Set([material, depthMaterial]));
        expect(materialNames()).toEqual([]);
    });

    it.each<[string, () => Scene | AssetContainer]>([
        ["scene", () => scene],
        [
            "asset container",
            () => {
                const container = new AssetContainer(scene);
                container.moveAllFromScene();
                return container;
            },
        ],
    ])("is disposed once with its %s", (_, getOwner) => {
        const first = new StandardMaterial("first", scene);
        new GaussianSplattingMaterial("a", scene);
        // The last material of the scene takes the place of the one that leaves it
        first.dispose();
        new GaussianSplattingMaterial("b", scene);
        const owner = getOwner();
        const materials = owner.materials.slice();
        expect(materials.map((material) => material.name)).toEqual(["gaussianSplattingDepth", "a", "b", "gaussianSplattingDepth"]);
        const removed: Material[] = [];
        scene.onMaterialRemovedObservable.add((material) => removed.push(material));

        owner.dispose();

        expect(removed).toHaveLength(4);
        expect(new Set(removed)).toEqual(new Set(materials));
    });

    it("is removed once, like the material, when the scene is disposed with their mesh", () => {
        // The scene disposes the materials first: then the mesh disposes its material again
        const mesh = new GaussianSplattingMesh("splats", null, scene);
        const material = mesh.material!;
        const depthMaterial = material.shadowDepthWrapper!.baseMaterial;
        const removed: Material[] = [];
        scene.onMaterialRemovedObservable.add((removedMaterial) => removed.push(removedMaterial));

        scene.dispose();

        expect(removed).toHaveLength(2);
        expect(new Set(removed)).toEqual(new Set([material, depthMaterial]));
    });
});
