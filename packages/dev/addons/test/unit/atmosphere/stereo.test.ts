import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { Scene } from "core/scene";
import { TargetCamera } from "core/Cameras/targetCamera";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Atmosphere } from "../../../src/atmosphere/atmosphere";
import { AtmospherePerCameraVariables } from "../../../src/atmosphere/atmospherePerCameraVariables";

import "core/Cameras/RigModes/stereoscopicRigMode";
import "core/Culling/ray";
import "core/Engines/Extensions/engine.multiview";
import "core/Shaders/pass.fragment";
import "core/Shaders/vrMultiviewToSingleview.fragment";

// The atmosphere refuses WebGL 1, which is what NullEngine reports.
class WebGL2NullEngine extends NullEngine {
    public override get version(): number {
        return 2;
    }
}

const Width = 256;
const Height = 128;

/** Off-axis (asymmetric) perspective projection, left handed, like the projection of an eye of an XR headset */
function OffAxisProjection(left: number, right: number, bottom: number, top: number, near = 0.1, far = 100): Matrix {
    const m = Matrix.PerspectiveFovLH(Math.PI / 2, 1, near, far).asArray();
    return Matrix.FromValues(
        2 / (right - left),
        0,
        0,
        0,
        0,
        2 / (top - bottom),
        0,
        0,
        -(right + left) / (right - left),
        -(top + bottom) / (top - bottom),
        m[10],
        m[11],
        0,
        0,
        m[14],
        m[15]
    );
}

/** A stereo camera whose eyes render side by side, with their own off-axis projections and views, as the eyes of an XR camera */
function CreateStereoCamera(scene: Scene) {
    const camera = new FreeCamera("stereo", new Vector3(0, 1.6, -5), scene);
    camera.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
    const [left, right] = camera.rigCameras;
    left.freezeProjectionMatrix(OffAxisProjection(-1.2, 0.8, -1.1, 0.9));
    right.freezeProjectionMatrix(OffAxisProjection(-0.8, 1.2, -1.1, 0.9));
    left.viewport = new Viewport(0, 0, 0.5, 1);
    right.viewport = new Viewport(0.5, 0, 0.5, 1);
    return { camera, left, right };
}

function InverseViewProjectionWithoutTranslation(camera: Camera): Matrix {
    const view = camera.getViewMatrix().clone();
    view.setTranslation(Vector3.Zero());
    return view.multiply(camera.getProjectionMatrix()).invert();
}

function ExpectMatrixClose(actual: { asArray(): ArrayLike<number> } | { m: ArrayLike<number> }, expected: Matrix) {
    const values = "m" in actual ? actual.m : actual.asArray();
    for (let i = 0; i < 16; i++) {
        expect(values[i]).toBeCloseTo(expected.m[i], 4);
    }
}

describe("Atmosphere with the eyes of a stereo or XR camera", () => {
    let engine: WebGL2NullEngine;
    let scene: Scene;
    let atmosphere: Atmosphere;

    beforeEach(() => {
        engine = new WebGL2NullEngine({ renderWidth: Width, renderHeight: Height, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        const light = new DirectionalLight("light", new Vector3(0.2, -1, 0.3), scene);
        atmosphere = new Atmosphere("atmosphere", scene, [light]);
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        atmosphere.dispose();
        scene.dispose();
        engine.dispose();
    });

    // the LUTs rendered while each camera renders
    function spyOnLuts() {
        const internals = atmosphere as unknown as {
            _drawSkyViewLut: () => void;
            _drawAerialPerspectiveLut: () => void;
            _updatePerCameraVariables: (camera: Camera) => void;
            _hasRenderedMultiScatteringLut: boolean;
            _transmittanceLut: { isDirty: boolean };
        };
        internals._hasRenderedMultiScatteringLut = true;
        Object.defineProperty(internals._transmittanceLut, "isDirty", { get: () => false, configurable: true });
        vi.spyOn(atmosphere, "isEnabled").mockReturnValue(true);
        const skyView: Array<Camera | null> = [];
        const aerialPerspective: Array<Camera | null> = [];
        const updates: Camera[] = [];
        vi.spyOn(internals, "_drawSkyViewLut").mockImplementation(() => skyView.push(scene.activeCamera));
        vi.spyOn(internals, "_drawAerialPerspectiveLut").mockImplementation(() => aerialPerspective.push(scene.activeCamera));
        const update = internals._updatePerCameraVariables.bind(atmosphere);
        vi.spyOn(internals, "_updatePerCameraVariables").mockImplementation((camera: Camera) => {
            updates.push(camera);
            update(camera);
        });
        return { skyView, aerialPerspective, updates };
    }

    function renderCamera(camera: Camera) {
        // as the scene renders a camera, and each of its eyes (their parent first)
        scene.onBeforeCameraRenderObservable.notifyObservers(camera);
        for (const eye of camera.cameraRigMode !== Camera.RIG_MODE_NONE && !camera._renderingMultiview ? camera._rigCameras : []) {
            scene._activeCamera = eye;
            scene.onBeforeCameraRenderObservable.notifyObservers(eye);
        }
    }

    it("renders the LUTs of each eye rendering one at a time, not of their camera, and the sky view LUT once per frame", () => {
        const { camera, left, right } = CreateStereoCamera(scene);
        const { skyView, aerialPerspective, updates } = spyOnLuts();

        renderCamera(camera);

        expect(updates).toEqual([left, right]);
        expect(aerialPerspective).toEqual([left, right]);
        expect(skyView).toEqual([left]);
        // each eye is composited with its own view and projection
        ExpectMatrixClose(atmosphere.cameraAtmosphereVariables.inverseViewProjectionMatrixWithoutTranslation as Matrix, InverseViewProjectionWithoutTranslation(right));

        // the next frame renders the sky view LUT again
        engine.endFrame();
        engine.beginFrame();
        renderCamera(camera);
        expect(skyView).toEqual([left, left]);
    });

    it("renders the LUTs of a camera without rig as before", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 1.6, -5), scene);
        const { skyView, aerialPerspective, updates } = spyOnLuts();

        scene._activeCamera = camera;
        renderCamera(camera);
        renderCamera(camera);

        expect(updates).toEqual([camera, camera]);
        expect(skyView).toEqual([camera, camera]);
        expect(aerialPerspective).toEqual([camera, camera]);
        ExpectMatrixClose(atmosphere.cameraAtmosphereVariables.inverseViewProjectionMatrixWithoutTranslation as Matrix, InverseViewProjectionWithoutTranslation(camera));
        ExpectMatrixClose(atmosphere.cameraAtmosphereVariables.inverseViewProjectionMatrixWithoutTranslationR as Matrix, InverseViewProjectionWithoutTranslation(camera));
    });

    it("gives each eye of a multiview camera its own view and projection", () => {
        const { camera, left, right } = CreateStereoCamera(scene);
        camera._renderingMultiview = true;
        const { updates } = spyOnLuts();

        scene._activeCamera = camera;
        renderCamera(camera);

        expect(updates).toEqual([camera]);
        const variables = atmosphere.cameraAtmosphereVariables;
        ExpectMatrixClose(variables.inverseViewProjectionMatrixWithoutTranslation as Matrix, InverseViewProjectionWithoutTranslation(left));
        ExpectMatrixClose(variables.inverseViewProjectionMatrixWithoutTranslationR as Matrix, InverseViewProjectionWithoutTranslation(right));
        // the aerial perspective LUT is the view of the left eye: the right eye locates its fragments in it
        ExpectMatrixClose(variables.viewProjectionMatrixWithoutTranslation as Matrix, InverseViewProjectionWithoutTranslation(left).invert());
        camera._renderingMultiview = false;
    });

    it("composites the sky of both eyes of a multiview camera with a multiview shader", () => {
        const { camera } = CreateStereoCamera(scene);
        scene._activeCamera = camera;
        const internals = atmosphere as unknown as { _isRenderingMultiview: () => boolean; _isGlobalLutsReady: boolean };
        vi.spyOn(atmosphere, "isEnabled").mockReturnValue(true);
        Object.defineProperty(atmosphere, "_isGlobalLutsReady", { get: () => true, configurable: true });

        atmosphere.drawSkyCompositor();
        const singleView = (atmosphere as unknown as { _skyCompositorEffectWrapper: { options: { defines: string[] } } })._skyCompositorEffectWrapper;
        expect(singleView.options.defines).not.toContain("#define MULTIVIEW");

        vi.spyOn(internals, "_isRenderingMultiview").mockReturnValue(true);
        atmosphere.drawSkyCompositor();
        const multiview = (atmosphere as unknown as { _skyCompositorMultiviewEffectWrapper: { options: { defines: string[] } } })._skyCompositorMultiviewEffectWrapper;
        expect(multiview.options.defines).toContain("#define MULTIVIEW");
    });
});

describe("Atmosphere PBR material plugin with the eyes of a stereo or XR camera", () => {
    let engine: WebGL2NullEngine;
    let scene: Scene;
    let atmosphere: Atmosphere;

    beforeEach(() => {
        engine = new WebGL2NullEngine({ renderWidth: Width, renderHeight: Height, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        const light = new DirectionalLight("light", new Vector3(0.2, -1, 0.3), scene);
        atmosphere = new Atmosphere("atmosphere", scene, [light]);
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        atmosphere.dispose();
        scene.dispose();
        engine.dispose();
    });

    function bindScreenToViewportUV(): number[] {
        const material = new PBRMaterial("material", scene);
        const plugin = material.pluginManager!.getPlugin("AtmospherePBRMaterialPlugin")!;
        const updateFloat4 = vi.fn();
        const uniformBuffer = { currentEffect: null, updateVector3: vi.fn(), updateFloat4, updateFloat2: vi.fn(), setTexture: vi.fn() };
        plugin.bindForSubMesh(uniformBuffer as never, scene, engine, null as never);
        return updateFloat4.mock.calls.find((args) => args[0] === "screenToViewportUV")!.slice(1);
    }

    it("samples the aerial perspective LUT relative to the viewport the material renders in", () => {
        engine.setViewport(new Viewport(0, 0, 1, 1));
        expect(bindScreenToViewportUV()).toEqual([1 / Width, 1 / Height, -0, -0]);

        // the right eye of a side by side rig: its fragments start at the middle of the framebuffer
        engine.setViewport(new Viewport(0.5, 0, 0.5, 1));
        const [sx, sy, ox, oy] = bindScreenToViewportUV();
        expect((Width / 2) * sx + ox).toBeCloseTo(0, 6);
        expect(Width * sx + ox).toBeCloseTo(1, 6);
        expect(sy).toBeCloseTo(1 / Height, 6);
        expect(oy).toBeCloseTo(0, 6);
    });

    it("locates the fragments of each eye in the aerial perspective LUT under multiview, GLSL and WGSL", () => {
        const material = new PBRMaterial("material", scene);
        const plugin = material.pluginManager!.getPlugin("AtmospherePBRMaterialPlugin")!;
        const glsl = Object.values(plugin.getCustomCode("fragment", ShaderLanguage.GLSL) ?? {}).join("\n");
        expect(glsl).toContain("#ifdef MULTIVIEW");
        expect(glsl).toContain("viewProjectionWithoutTranslation * vec4(vPositionW - cameraPosition, 1.)");
        expect(glsl).toContain("gl_FragCoord.xy * screenToViewportUV.xy + screenToViewportUV.zw");
        const wgsl = Object.values(plugin.getCustomCode("fragment", ShaderLanguage.WGSL) ?? {}).join("\n");
        expect(wgsl).toContain("fragmentInputs.position.xy * uniforms.screenToViewportUV.xy + uniforms.screenToViewportUV.zw");
    });
});

describe("AtmospherePerCameraVariables", () => {
    it("gives the right eye its own inverse view projection, and the view projection of the camera", () => {
        const engine = new WebGL2NullEngine();
        const scene = new Scene(engine);
        const { left, right } = CreateStereoCamera(scene);
        const variables = new AtmospherePerCameraVariables();

        variables.update(left, 6360, 6360.01, 6460, new Vector3(0, 1, 0), 0, right);

        ExpectMatrixClose(variables.inverseViewProjectionMatrixWithoutTranslation as Matrix, InverseViewProjectionWithoutTranslation(left));
        ExpectMatrixClose(variables.inverseViewProjectionMatrixWithoutTranslationR as Matrix, InverseViewProjectionWithoutTranslation(right));
        const identity = (variables.viewProjectionMatrixWithoutTranslation as Matrix).multiply(variables.inverseViewProjectionMatrixWithoutTranslation as Matrix);
        ExpectMatrixClose(identity, Matrix.Identity());

        scene.dispose();
        engine.dispose();
    });
});

describe("Atmosphere with a camera rendering both eyes at once (multiview) and post-processes", () => {
    let engine: WebGL2NullEngine;
    let scene: Scene;
    let atmosphere: Atmosphere;

    beforeEach(() => {
        engine = new WebGL2NullEngine({ renderWidth: Width, renderHeight: Height, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
        scene = new Scene(engine);
        const light = new DirectionalLight("light", new Vector3(0.2, -1, 0.3), scene);
        atmosphere = new Atmosphere("atmosphere", scene, [light]);
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        vi.restoreAllMocks();
        atmosphere.dispose();
        scene.dispose();
        engine.dispose();
    });

    // The head of an XR session with multiview layers: it renders both eyes at once into the two layers of its output, and its eyes run
    // its post-processes for each eye
    function CreateMultiviewHead(): Camera {
        const head = new FreeCamera("head", new Vector3(0, 1.6, -5), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        scene.activeCamera = head;
        const eyes = [-0.032, 0.032].map((x, index) => {
            const eye = new TargetCamera(`eye${index}`, new Vector3(x, 1.6, -5), scene);
            eye.isRigCamera = true;
            eye.rigParent = head;
            return eye;
        });
        head._rigCameras.push(...eyes);
        head.outputRenderTarget = new MultiviewRenderTarget(scene, { width: Width, height: Height });
        head._renderingMultiview = true;
        return head;
    }

    // renders frames until the eyes can run their post-processes (their shaders are imported and compiled asynchronously); the atmosphere
    // itself does not get ready here (its LUTs are not rendered by the null engine), which does not change how it binds the frame buffers
    async function RenderUntilEyesPostProcess(head: Camera) {
        for (let frame = 0; frame < 50 && !head._multiviewPostProcessing?.isRenderingScene; frame++) {
            await vi.dynamicImportSettled();
            await new Promise((resolve) => setTimeout(resolve, 0));
            scene.render();
        }
    }

    // a single-view post-process (not a prepass effect): nothing rebinds the target of the scene after the atmosphere renders its LUTs
    it("draws the scene into the target the eyes post-process, not into the output", async () => {
        const head = CreateMultiviewHead();
        new PassPostProcess("pass", 1, head);
        head._cascadePostProcessesToRigCams();
        const draws: unknown[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => draws.push(engine._currentRenderTarget));

        await RenderUntilEyesPostProcess(head);
        draws.length = 0;
        scene.render();

        const postProcessing = head._multiviewPostProcessing as unknown as { _sceneTarget: unknown };
        expect(postProcessing).toBeTruthy();
        expect(draws.length).toBe(1);
        expect(draws[0]).toBe(postProcessing._sceneTarget);
        expect(draws[0]).not.toBe(head.outputRenderTarget!.renderTarget);
    });

    it("draws a camera without post-processes into its output, and a camera without output into the default framebuffer", async () => {
        const head = CreateMultiviewHead();
        const draws: unknown[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => draws.push(engine._currentRenderTarget));
        scene.render();
        expect(draws).toEqual([head.outputRenderTarget!.renderTarget]);

        head.outputRenderTarget = null;
        head._renderingMultiview = false;
        head.cameraRigMode = Camera.RIG_MODE_NONE;
        head._rigCameras.length = 0;
        draws.length = 0;
        scene.render();
        expect(draws).toEqual([null]);
    });
});
