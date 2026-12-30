import { afterEach, describe, expect, it } from "vitest";

import "core/Animations/animatable";
import "core/Animations/animation";
import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { Camera } from "core/Cameras/camera";
import { AnaglyphArcRotateCamera } from "core/Cameras/Stereoscopic/anaglyphArcRotateCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

const FovModes = [
    { fovModeName: "vertical", fovMode: Camera.FOVMODE_VERTICAL_FIXED },
    { fovModeName: "horizontal", fovMode: Camera.FOVMODE_HORIZONTAL_FIXED },
];
const Sizes = [
    { width: 1920, height: 1080 },
    { width: 800, height: 800 },
    { width: 390, height: 844 },
];
const Cases = FovModes.flatMap((fovMode) => Sizes.map((size) => ({ ...fovMode, ...size })));

describe("ArcRotateCamera distance to fit a mesh", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;

    const createScene = (width: number, height: number) => {
        engine = new NullEngine({ renderWidth: width, renderHeight: height, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        box = CreateBox("box", { size: 2 }, scene);
    };

    const createCamera = (width: number, height: number) => {
        createScene(width, height);
        return new ArcRotateCamera("camera", 1, 1.2, 10, Vector3.Zero(), scene);
    };

    // Part of the view that the bounding sphere of the box takes on the tighter axis: 1 fits exactly, more is cut off
    const getFill = (radius: number, view: Camera) => {
        const projection = view.getProjectionMatrix(true).m;
        return Math.tan(Math.asin(Math.sqrt(3) / radius)) * Math.max(projection[0], projection[5]);
    };

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it.each(Cases)("zoomOn fits the mesh with a $fovModeName fixed fov at $width x $height", ({ fovMode, width, height }) => {
        const camera = createCamera(width, height);
        camera.fovMode = fovMode;

        camera.zoomOn([box]);

        expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
    });

    it.each(Cases)("FramingBehavior fits the mesh with a $fovModeName fixed fov at $width x $height", ({ fovMode, width, height }) => {
        const camera = createCamera(width, height);
        camera.fovMode = fovMode;
        camera.useFramingBehavior = true;
        const framingBehavior = camera.framingBehavior!;
        framingBehavior.radiusScale = 1;
        framingBehavior.framingTime = 0;

        framingBehavior.zoomOnMesh(box);

        expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
    });

    it.each(Sizes)("zoomOn ignores fovMode for an orthographic camera at $width x $height", ({ width, height }) => {
        const camera = createCamera(width, height);
        camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
        const zoomOn = (fovMode: number) => {
            camera.fovMode = fovMode;
            camera.zoomOn([box]);
            return [camera.radius, camera.orthoLeft, camera.orthoRight, camera.orthoBottom, camera.orthoTop];
        };

        expect(zoomOn(Camera.FOVMODE_HORIZONTAL_FIXED)).toEqual(zoomOn(Camera.FOVMODE_VERTICAL_FIXED));
    });

    it.each(Cases)("zoomOn fits the mesh in the views of a stereo camera with a $fovModeName fixed fov at $width x $height", ({ fovMode, width, height }) => {
        createScene(width, height);
        const camera = new AnaglyphArcRotateCamera("camera", 1, 1.2, 10, Vector3.Zero(), 0.0637, scene);
        camera.fovMode = fovMode;

        camera.zoomOn([box]);
        scene.render();

        for (const view of camera.rigCameras) {
            expect(getFill(camera.radius, view)).toBeCloseTo(1, 6);
        }
    });
});
