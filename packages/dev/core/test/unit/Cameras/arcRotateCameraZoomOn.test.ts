import { afterEach, describe, expect, it, vi } from "vitest";

import "core/Animations/animatable";
import { Animation } from "core/Animations/animation";
import { BouncingBehavior } from "core/Behaviors/Cameras/bouncingBehavior";
import { FramingBehavior } from "core/Behaviors/Cameras/framingBehavior";
import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { Camera } from "core/Cameras/camera";
import "core/Collisions/collisionCoordinator";
import "core/Culling/ray";
import { AnaglyphArcRotateCamera } from "core/Cameras/Stereoscopic/anaglyphArcRotateCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PointerEventTypes, PointerInfo } from "core/Events/pointerEvents";
import { Matrix, Vector3, Vector4 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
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
const Landscape = Sizes[0];
const Portrait = Sizes[2];
const Cases = FovModes.flatMap((fovMode) => Sizes.map((size) => ({ ...fovMode, ...size })));

describe("ArcRotateCamera distance to fit a mesh", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;

    const createScene = (width: number, height: number) => {
        engine = new NullEngine({ renderWidth: width, renderHeight: height, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        vi.spyOn(engine, "getDeltaTime").mockReturnValue(16);
        scene = new Scene(engine);
        scene.useConstantAnimationDeltaTime = true;
        box = CreateBox("box", { size: 2 }, scene);
    };

    const createCamera = (width: number, height: number) => {
        createScene(width, height);
        return new ArcRotateCamera("camera", 1, 1.2, 10, Vector3.Zero(), scene);
    };

    const createParent = (position: Vector3, scaling = 1, rotation = Vector3.Zero(), parent: TransformNode | null = null) => {
        const node = new TransformNode("parent", scene);
        node.parent = parent;
        node.position = position;
        node.rotation = rotation;
        node.scaling.setAll(scaling);
        node.computeWorldMatrix(true);
        return node;
    };

    const zoomOn = (camera: ArcRotateCamera) => camera.zoomOn([box]);

    const frame = (camera: ArcRotateCamera, framingTime = 0) => {
        camera.useFramingBehavior = true;
        const framingBehavior = camera.framingBehavior!;
        framingBehavior.framingTime = framingTime;
        framingBehavior.autoCorrectCameraLimitsAndSensibility = false;
        framingBehavior.zoomOnMesh(box);
    };

    const Entries = [
        { name: "zoomOn", fitBox: zoomOn },
        { name: "FramingBehavior", fitBox: (camera: ArcRotateCamera) => frame(camera) },
    ];
    const EntriesKeepingMaxZ = [
        { name: "zoomOn without updating maxZ", fitBox: (camera: ArcRotateCamera) => camera.zoomOn([box], true) },
        { name: "FramingBehavior", fitBox: (camera: ArcRotateCamera) => frame(camera) },
    ];

    // Distance that only takes the fov into account, as if it was always vertical
    const getVerticalFovDistance = (camera: Camera, sphereRadius = Math.sqrt(3)) => {
        const slope = Math.tan(camera.fov / 2) * Math.min(1, engine.getAspectRatio(camera));
        return sphereRadius * Math.sqrt(1 + 1 / (slope * slope));
    };

    // Checks the corners of the box against all planes of the view volume
    const isBoxInView = (camera: Camera) => {
        const transform = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
        return box.getBoundingInfo().boundingBox.vectorsWorld.every((corner) => {
            const { x, y, z, w } = Vector4.TransformCoordinates(corner, transform);
            return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= w;
        });
    };

    const scrollWheel = (camera: ArcRotateCamera, deltaY: number) => {
        camera.inputs.attached.mousewheel.attachControl();
        scene.onPointerObservable.notifyObservers(new PointerInfo(PointerEventTypes.POINTERWHEEL, { deltaY } as WheelEvent, null), PointerEventTypes.POINTERWHEEL);
    };

    // Renders until the camera stops, and returns whether the box was in view in each frame
    const renderUntilStopped = (camera: ArcRotateCamera) => {
        const views: boolean[] = [];
        const getPose = () => [camera.alpha, camera.beta, camera.radius, ...camera.target.asArray(), ...camera.targetScreenOffset.asArray()].join();
        let still = 0;
        // An animation that is replaced in each frame keeps running without moving the camera
        while (still < (scene.animatables.length || camera.isInterpolating ? 30 : 3) && views.length < 1000) {
            const pose = getPose();
            scene.render();
            views.push(isBoxInView(camera));
            still = getPose() === pose ? still + 1 : 0;
        }
        return views;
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

    describe.each(Entries)("$name", ({ fitBox }) => {
        it.each(Cases)("fits the mesh with a $fovModeName fixed fov at $width x $height", ({ fovMode, width, height }) => {
            const camera = createCamera(width, height);
            camera.fovMode = fovMode;

            fitBox(camera);

            // In portrait, the distance for a vertical fov is already large enough for a horizontal one
            const fill = fovMode === Camera.FOVMODE_HORIZONTAL_FIXED && width < height ? getFill(getVerticalFovDistance(camera), camera) : 1;
            expect(getFill(camera.radius, camera)).toBeCloseTo(fill, 6);
            expect(isBoxInView(camera)).toBe(true);
        });

        it("keeps a small mesh behind the near plane in portrait with a horizontal fixed fov", () => {
            const camera = createCamera(Portrait.width, Portrait.height);
            camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
            box.scaling.setAll(0.25);
            box.computeWorldMatrix(true);

            fitBox(camera);

            expect(isBoxInView(camera)).toBe(true);
        });

        it.each([
            { ...Portrait, fovMode: Camera.FOVMODE_HORIZONTAL_FIXED, isFrozenVertical: true },
            { ...Landscape, fovMode: Camera.FOVMODE_VERTICAL_FIXED, isFrozenVertical: false },
        ])("fits the mesh in a frozen projection that doesn't follow fovMode at $width x $height", ({ width, height, fovMode, isFrozenVertical }) => {
            const camera = createCamera(width, height);
            camera.fovMode = fovMode;
            camera.freezeProjectionMatrix(Matrix.PerspectiveFovLHToRef(camera.fov, width / height, 1, 1000, new Matrix(), isFrozenVertical));

            fitBox(camera);

            expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
            expect(isBoxInView(camera)).toBe(true);
        });

        it.each([false, true])("moves away for an off-center frozen projection (right-handed: %s)", (rightHanded) => {
            const camera = createCamera(Landscape.width, Landscape.height);
            scene.useRightHandedSystem = rightHanded;
            const projection = camera.getProjectionMatrix(true).clone();
            projection.addAtIndex(9, 0.6);
            camera.freezeProjectionMatrix(projection);

            fitBox(camera);

            expect(camera.radius).toBeGreaterThan(getVerticalFovDistance(camera));
            expect(isBoxInView(camera)).toBe(true);
        });

        it("doesn't move the mesh behind the far plane of a frozen projection", () => {
            const camera = createCamera(Landscape.width, Landscape.height);
            camera.freezeProjectionMatrix(Matrix.PerspectiveFovLHToRef(0.4, 1, 1, 7, new Matrix()));

            fitBox(camera);

            expect(camera.radius).toBeCloseTo(getVerticalFovDistance(camera), 12);
        });
    });

    it.each(FovModes)("zoomOn leaves the target to focusOn with a $fovModeName fixed fov", ({ fovMode }) => {
        class CameraWithFixedTarget extends ArcRotateCamera {
            public override focusOn() {}
        }
        createScene(Landscape.width, Landscape.height);
        const target = new Vector3(1, 2, 3);
        const camera = new CameraWithFixedTarget("camera", 1, 1.2, 10, target, scene);
        camera.fovMode = fovMode;

        zoomOn(camera);

        expect(camera.target).toBe(target);
        expect(camera.target.asArray()).toEqual([1, 2, 3]);
        expect(camera.radius).not.toBe(10);

        // The position of a target host is only applied when rendering
        const host = createParent(new Vector3(4, 5, 6));
        camera.setTarget(host);
        host.position.x = 7;
        host.computeWorldMatrix(true);

        zoomOn(camera);

        expect(camera.target.asArray()).toEqual([4, 5, 6]);
    });

    it.each(Sizes)("doesn't change the distance when a projection with a vertical fixed fov is frozen at $width x $height", ({ width, height }) => {
        const camera = createCamera(width, height);
        for (const fov of [0.3, 0.8, 1.3]) {
            camera.fov = fov;
            camera.zoomOn([box]);
            const radius = camera.radius;

            camera.getProjectionMatrix(true);
            camera.freezeProjectionMatrix();
            camera.zoomOn([box]);
            camera.unfreezeProjectionMatrix();

            expect(camera.radius).toBe(radius);
        }
    });

    it.each([0, -1].flatMap((scale) => [false, true].map((isFrozen) => ({ scale, isFrozen }))))(
        "doesn't change the distance for a scale of $scale (frozen projection: $isFrozen)",
        ({ scale, isFrozen }) => {
            const camera = createCamera(Landscape.width, Landscape.height);
            camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
            if (isFrozen) {
                camera.freezeProjectionMatrix(Matrix.PerspectiveFovLHToRef(0.4, 1, 1, 1000, new Matrix()));
            }
            camera.useFramingBehavior = true;
            camera.framingBehavior!.radiusScale = scale;
            frame(camera);
            // A negative distance is the largest one for the wider direction
            const slopeX = Math.tan(camera.fov / 2) * engine.getAspectRatio(camera);
            expect(camera.radius).toBeCloseTo(scale * Math.sqrt(3) * Math.sqrt(1 + 1 / (slopeX * slopeX)), 12);

            camera.zoomOnFactor = scale;
            camera.zoomOn([box]);
            expect(camera.radius).toBeCloseTo(scale * getVerticalFovDistance(camera), 12);
            expect(camera.maxZ).toBeCloseTo(2 * getVerticalFovDistance(camera), 12);
        }
    );

    describe("with a far plane at 10", () => {
        const createCameraWithFarPlane = () => {
            const camera = createCamera(Landscape.width, Landscape.height);
            camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
            camera.maxZ = 10;
            return camera;
        };

        it("moves away when the mesh still fits in front of it", () => {
            const camera = createCameraWithFarPlane();
            camera.zoomOn([box], true);
            expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
        });

        it.each<[string, (camera: ArcRotateCamera) => void]>([
            ["a larger mesh", () => box.scaling.setAll(1.5)],
            ["a larger zoomOnFactor", (camera) => (camera.zoomOnFactor = 1.5)],
            ["a locked target", (camera) => (camera.lockedTarget = new Vector3(3, 0, 0))],
            ["a target host", (camera) => camera.setTarget(createParent(new Vector3(3, 0, 0)))],
            [
                "the bounding center of a target host",
                (camera) => {
                    const host = CreateBox("host", {}, scene);
                    host.position.x = 0.5;
                    host.computeWorldMatrix(true);
                    camera.setTarget(host, true);
                },
            ],
            ["a tilted projection plane", (camera) => (camera.projectionPlaneTilt = 0.1)],
            [
                "a frozen projection and a screen offset",
                (camera) => {
                    camera.freezeProjectionMatrix(Matrix.PerspectiveFovLHToRef(0.6, 1, 1, 8, new Matrix()));
                    camera.targetScreenOffset.x = 2;
                },
            ],
        ])("keeps the distance for %s", (_, change) => {
            const camera = createCameraWithFarPlane();
            change(camera);
            box.computeWorldMatrix(true);

            camera.zoomOn([box], true);

            const distance = getVerticalFovDistance(camera, box.getBoundingInfo().boundingSphere.radiusWorld);
            expect(camera.radius).toBeCloseTo(distance * camera.zoomOnFactor, 12);
        });

        it.each(EntriesKeepingMaxZ)("doesn't move the mesh behind it when a parent moves the camera away ($name)", ({ fitBox }) => {
            const camera = createCameraWithFarPlane();
            [camera.alpha, camera.beta] = [-Math.PI / 2, Math.PI / 2];
            camera.parent = createParent(new Vector3(0, 0, -4));

            fitBox(camera);

            expect(isBoxInView(camera)).toBe(true);
        });

        it.each(EntriesKeepingMaxZ)("doesn't move the mesh behind it when lowerTargetYLimit raises the target ($name)", ({ fitBox }) => {
            const camera = createCameraWithFarPlane();
            [camera.alpha, camera.beta] = [0, 0.1];
            camera.lowerTargetYLimit = 2;

            fitBox(camera);
            // Rendering applies the limit
            camera._checkInputs();

            expect(camera.target.y).toBe(2);
            expect(isBoxInView(camera)).toBe(true);
        });

        it.each(EntriesKeepingMaxZ)("moves away when lowerTargetYLimit is below the target ($name)", ({ fitBox }) => {
            const camera = createCameraWithFarPlane();
            [camera.alpha, camera.beta] = [0, 0.1];
            camera.lowerTargetYLimit = -0.5;

            fitBox(camera);
            camera._checkInputs();

            expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
            expect(isBoxInView(camera)).toBe(true);
        });

        it.each(EntriesKeepingMaxZ)("keeps the distance when lowerTargetYLimit raises a target that differs from the current one ($name)", ({ fitBox }) => {
            const camera = createCameraWithFarPlane();
            camera.maxZ = 40;
            camera.lowerTargetYLimit = 0.2;
            box.position.x = 1;
            box.computeWorldMatrix(true);

            fitBox(camera);

            expect(camera.radius).toBeCloseTo(getVerticalFovDistance(camera), 12);
        });

        it.each([
            { name: "a large positionScale", mode: FramingBehavior.FitFrustumSidesMode, positionScale: 2.5, lockedTarget: null },
            { name: "a large positionScale in IgnoreBoundsSizeMode", mode: FramingBehavior.IgnoreBoundsSizeMode, positionScale: 2.5, lockedTarget: null },
            { name: "a locked target", mode: FramingBehavior.FitFrustumSidesMode, positionScale: 0.5, lockedTarget: new Vector3(3, 0, 0) },
        ])("keeps the distance when FramingBehavior is going to look past the mesh because of $name", ({ mode, positionScale, lockedTarget }) => {
            const camera = createCameraWithFarPlane();
            camera.lockedTarget = lockedTarget;
            camera.useFramingBehavior = true;
            camera.framingBehavior!.mode = mode;
            camera.framingBehavior!.positionScale = positionScale;
            const calculateRadius = vi.spyOn(camera, "_calculateLowerRadiusFromModelBoundingSphere");

            // The target only changes during the animation that this starts
            camera.framingBehavior!.zoomOnMesh(box);

            expect(calculateRadius.mock.results[0].value).toBeCloseTo(getVerticalFovDistance(camera), 12);
        });

        it.each<[string, (camera: ArcRotateCamera) => void]>([
            ["maxZ is 0", (camera) => (camera.maxZ = 0)],
            ["ignoreCameraMaxZ is set", (camera) => (camera.ignoreCameraMaxZ = true)],
        ])("doesn't limit the distance when %s", (_, change) => {
            const camera = createCameraWithFarPlane();
            camera.maxZ = 5;
            change(camera);

            camera.zoomOn([box], true);

            expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
            expect(renderUntilStopped(camera)).not.toContain(false);
        });

        it("is replaced by zoomOn", () => {
            const camera = createCameraWithFarPlane();
            camera.maxZ = 5;
            camera.zoomOn([box]);
            expect(getFill(camera.radius, camera)).toBeCloseTo(1, 6);
            expect(isBoxInView(camera)).toBe(true);
        });
    });

    it.each(Entries.flatMap((entry) => [false, true].map((isFrozen) => ({ ...entry, isFrozen }))))(
        "$name doesn't change the distance for a camera with a parent (frozen projection: $isFrozen)",
        ({ fitBox, isFrozen }) => {
            const camera = createCamera(Landscape.width, Landscape.height);
            fitBox(camera);
            const radius = camera.radius;
            expect(radius).toBeCloseTo(getVerticalFovDistance(camera), 12);

            camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
            if (isFrozen) {
                camera.freezeProjectionMatrix(Matrix.PerspectiveFovLHToRef(0.4, 1, 1, 1000, new Matrix()));
            }
            const parents = [
                createParent(new Vector3(1, 2, 3)),
                createParent(Vector3.Zero(), 0.5),
                createParent(Vector3.Zero(), 1, new Vector3(0.3, 0.5, 0.7)),
                createParent(new Vector3(1, 0, 0), 2, Vector3.Zero(), createParent(new Vector3(0, 0, 3), 1.5, new Vector3(0, 1, 0))),
            ];
            for (const parent of parents) {
                camera.parent = parent;
                fitBox(camera);
                expect(camera.radius).toBe(radius);
            }

            camera.parent = null;
            fitBox(camera);
            expect(camera.radius).toBeGreaterThan(radius);
        }
    );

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

    describe.each([...EntriesKeepingMaxZ, { name: "FramingBehavior with an animation", fitBox: (camera: ArcRotateCamera) => frame(camera, 500) }])(
        "with a camera that moves after the fit ($name)",
        ({ fitBox }) => {
            const createMovingCamera = () => {
                const camera = createCamera(Landscape.width, Landscape.height);
                camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
                [camera.alpha, camera.beta, camera.radius] = [-Math.PI / 2, Math.PI / 2, 4];
                camera.maxZ = 8;
                box.scaling.y = 0.5;
                box.computeWorldMatrix(true);
                return camera;
            };
            // The first distance that is calculated is the one for the fit
            const fitAndGetDistance = (camera: ArcRotateCamera) => {
                const calculateRadius = vi.spyOn(camera, "_calculateLowerRadiusFromModelBoundingSphere");
                fitBox(camera);
                return calculateRadius.mock.results[0].value;
            };

            it.each<[string, (camera: ArcRotateCamera) => void]>([
                [
                    "the bouncing behavior at upperRadiusLimit",
                    (camera) => {
                        camera.useBouncingBehavior = true;
                        camera.upperRadiusLimit = 5;
                    },
                ],
                [
                    "the bouncing behavior at lowerRadiusLimit",
                    (camera) => {
                        camera.addBehavior(new BouncingBehavior());
                        camera.lowerRadiusLimit = 4;
                    },
                ],
                [
                    "wheel inertia",
                    (camera) => {
                        scrollWheel(camera, 36);
                        scene.render();
                    },
                ],
                ["wheel input that isn't applied yet", (camera) => scrollWheel(camera, 36)],
                [
                    "wheel inertia with zoomToMouseLocation",
                    (camera) => {
                        camera.zoomToMouseLocation = true;
                        [scene.pointerX, scene.pointerY] = [Landscape.width / 2, Landscape.height / 2];
                        scrollWheel(camera, 36);
                    },
                ],
                ["inertialRadiusOffset", (camera) => (camera.inertialRadiusOffset = -0.3)],
                ["inertialPanningX", (camera) => (camera.inertialPanningX = 0.01)],
                ["an interpolation of the target", (camera) => camera.interpolateTo(camera.alpha, camera.beta, NaN, new Vector3(0, 0, -2.75), camera.targetScreenOffset, 0.02)],
                [
                    "an animation of the camera",
                    (camera) => {
                        // Otherwise, setting the target also changes the radius
                        camera.overrideCloneAlphaBetaRadius = true;
                        Animation.CreateAndStartAnimation("target", camera, "target", 60, 60, Vector3.Zero(), new Vector3(0, 0, -2.75), Animation.ANIMATIONLOOPMODE_CONSTANT);
                    },
                ],
                [
                    "collisions",
                    (camera) => {
                        scene.collisionsEnabled = camera.checkCollisions = true;
                    },
                ],
            ])("keeps the distance and the mesh in view for %s", (_, move) => {
                const camera = createMovingCamera();
                move(camera);

                expect(fitAndGetDistance(camera)).toBeCloseTo(getVerticalFovDistance(camera, 1.5), 12);

                const views = renderUntilStopped(camera);
                expect(camera.radius).toBeGreaterThanOrEqual(getVerticalFovDistance(camera, 1.5) * (1 - 1e-6));
                expect(views.at(-1)).toBe(true);
            });

            it("keeps the distance when moving away would exceed upperRadiusLimit", () => {
                const camera = createMovingCamera();
                camera.upperRadiusLimit = 6;
                expect(fitAndGetDistance(camera)).toBeCloseTo(getVerticalFovDistance(camera, 1.5), 12);
            });

            it("moves away below upperRadiusLimit and after the camera stopped", () => {
                const camera = createMovingCamera();
                camera.upperRadiusLimit = 7;
                scrollWheel(camera, 36);
                renderUntilStopped(camera);

                expect(fitAndGetDistance(camera)).toBeGreaterThan(6);
                expect(renderUntilStopped(camera).at(-1)).toBe(true);
                expect(camera.radius).toBeGreaterThan(6);
            });
        }
    );

    it("never ends up closer than with the previous distance, and never hides what stayed in view there", () => {
        let seed = 9;
        const random = (min: number, max: number) => {
            seed = (seed * 48271) % 2147483647;
            return min + (seed / 2147483647) * (max - min);
        };
        const pick = <T>(...values: T[]) => values[Math.floor(random(0, values.length))];
        const randomVector = (size: number) => new Vector3(random(-size, size), random(-size, size), random(-size, size));

        // Each of these can still move the camera after the fit
        const moves: ((camera: ArcRotateCamera) => void)[] = [
            (camera) => scrollWheel(camera, random(-10, 50)),
            (camera) => {
                camera.zoomToMouseLocation = true;
                [scene.pointerX, scene.pointerY] = [random(0, 1500), random(0, 800)];
                scrollWheel(camera, random(-10, 50));
            },
            (camera) => (camera.inertialRadiusOffset = random(-0.4, 0.1)),
            (camera) => ([camera.inertialAlphaOffset, camera.inertialBetaOffset] = [random(-0.1, 0.1), random(-0.05, 0.05)]),
            (camera) => ([camera.inertialPanningX, camera.inertialPanningY] = [random(-0.1, 0.1), random(-0.1, 0.1)]),
            (camera) => (camera.movement.panAccumulatedPixels.x += random(-0.1, 0.1)),
            (camera) => (camera.movement.rotationAccumulatedPixels.x += random(-0.1, 0.1)),
            (camera) => camera.interpolateTo(pick(NaN, random(0, 6)), NaN, pick(NaN, NaN, random(3, 9)), randomVector(3), camera.targetScreenOffset, random(0.02, 0.1)),
            (camera) => {
                Animation.CreateAndStartAnimation("target", camera, "target", 60, 30, camera.target.clone(), randomVector(3), Animation.ANIMATIONLOOPMODE_CONSTANT);
            },
            (camera) => {
                camera.addBehavior(new BouncingBehavior());
                [camera.lowerRadiusLimit, camera.upperRadiusLimit] = [pick(null, random(1, 2)), random(5, 8)];
            },
            (camera) => {
                const wall = CreateBox("wall", { width: 100, height: 100, depth: 0.01 }, scene);
                wall.position.z = -random(4, 8);
                wall.rotation.set(random(-1, 1), random(-1, 1), 0);
                wall.checkCollisions = scene.collisionsEnabled = camera.checkCollisions = true;
            },
        ];

        // Returns the final radius, and whether the box was in view in each frame
        const run = (usePreviousDistance: boolean) => {
            const width = random(300, 1500);
            const camera = createCamera(width, width / pick(random(0.4, 1), random(1, 3), random(1.2, 2), random(1.2, 2)));
            camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
            camera.fov = pick(0.8, random(0.5, 1.4));
            [camera.alpha, camera.beta, camera.radius] = [pick(-Math.PI / 2, random(0, 6)), Math.PI / 2 + random(-0.8, 0.8), random(3, 5)];
            camera.maxZ = pick(0, random(6, 10), random(6, 10), random(6, 10));
            camera.upperRadiusLimit = pick(null, null, null, random(3, 10));
            camera.lowerTargetYLimit = pick(-Infinity, -Infinity, -Infinity, random(-2, 2));
            camera.targetScreenOffset.x = pick(0, 0, 0, random(-1, 1));
            camera.projectionPlaneTilt = random(0, 1) < 0.1 ? random(-0.5, 0.5) : 0;
            camera.lockedTarget = random(0, 1) < 0.1 ? randomVector(1) : null;
            if (random(0, 1) < 0.15) {
                const projection = Matrix.PerspectiveFovLHToRef(
                    random(0.2, 1.8),
                    random(0.4, 2.5),
                    0.1,
                    pick(1000, random(5, 30)),
                    new Matrix(),
                    true,
                    false,
                    pick(0, random(-0.3, 0.3))
                );
                projection.addAtIndex(8, pick(0, random(-1.2, 1.2)));
                camera.freezeProjectionMatrix(projection);
            }
            if (random(0, 1) < 0.07) {
                camera.parent = createParent(randomVector(3), pick(1, random(0.3, 2)), randomVector(1));
            }
            box.scaling.set(1, random(0.3, 1), 1).scaleInPlace(pick(1, random(0.3, 1.2)));
            box.position = pick(Vector3.Zero(), Vector3.Zero(), randomVector(1));
            box.computeWorldMatrix(true);

            for (let count = pick(0, 1, 1, 2); count > 0; count--) {
                pick(...moves)(camera);
                pick(
                    () => {},
                    () => scene.render()
                )();
            }

            if (usePreviousDistance) {
                vi.spyOn(camera, "_calculateLowerRadiusFromModelBoundingSphere").mockImplementation((min, max, scale = 1) =>
                    getVerticalFovDistance(camera, Vector3.Distance(min, max) * 0.5 * scale)
                );
            }
            camera.useFramingBehavior = true;
            const framingBehavior = camera.framingBehavior!;
            camera.zoomOnFactor = framingBehavior.radiusScale = pick(1, 1, random(0.7, 1.5));
            framingBehavior.positionScale = pick(0.5, random(0, 1));
            pick(zoomOn, ...EntriesKeepingMaxZ.map(({ fitBox }) => fitBox), (fitted: ArcRotateCamera) => frame(fitted, random(50, 500)))(camera);

            const views = renderUntilStopped(camera);
            const { radius } = camera;
            scene.dispose();
            engine.dispose();
            return { radius, views };
        };

        const fits = { before: 0, after: 0 };
        for (let index = 0; index < 600; index++) {
            const start = seed;
            const before = run(true);
            seed = start;
            const after = run(false);

            expect(after.radius, `radius in run ${index}`).toBeGreaterThanOrEqual(before.radius - Math.abs(before.radius) * 1e-6);
            // The camera can also fly through the box, so what is only in view at the end doesn't count
            expect(before.views.includes(false) || !after.views.includes(false), `run ${index}`).toBe(true);
            fits.before += Number(before.views.at(-1));
            fits.after += Number(after.views.at(-1));
        }
        expect(fits.after).toBeGreaterThan(fits.before);
    });
});
