import { Effect } from "core/Materials/effect";
import { FloatingOriginCurrentScene, OverrideMatrixFunctions, ResetMatrixFunctions } from "core/Materials/floatingOriginMatrixOverrides";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { Matrix, Quaternion, Vector3 } from "core/Maths/math.vector";

describe("Floating origin matrix overrides", () => {
    const offset = new Vector3(100, 20, -300);
    const originalGetScene = FloatingOriginCurrentScene.getScene;

    beforeEach(() => {
        OverrideMatrixFunctions();
        FloatingOriginCurrentScene.getScene = () => ({ floatingOriginOffset: offset }) as any;
    });

    afterEach(() => {
        ResetMatrixFunctions();
        FloatingOriginCurrentScene.getScene = originalGetScene;
    });

    // The world matrix as the floating origin override hands it on to the effect
    function offsetWorld(world: Matrix): Matrix {
        let sent: Matrix | null = null;
        const effect = Object.create(Effect.prototype);
        effect._setMatrixOverride = (_name: string, matrix: Matrix) => {
            sent = Matrix.FromArray(matrix.asArray());
        };
        effect.setMatrix("world", world);
        return sent!;
    }

    // Where the world matrix places each corner of a cube round the origin, less the offset, and where the offset matrix
    // places it: the two should match
    function placedCorners(world: Matrix): Array<[Vector3, Vector3]> {
        const offsetMatrix = offsetWorld(world);
        const corners: Array<[Vector3, Vector3]> = [];
        for (const x of [-1, 1]) {
            for (const y of [-1, 1]) {
                for (const z of [-1, 1]) {
                    const point = new Vector3(x, y, z);
                    corners.push([Vector3.TransformCoordinates(point, world).subtract(offset), Vector3.TransformCoordinates(point, offsetMatrix)]);
                }
            }
        }
        return corners;
    }

    it("offsets an affine world matrix", () => {
        const world = Matrix.Compose(new Vector3(2, 3, 4), Quaternion.RotationYawPitchRoll(0.3, 0.2, 0.1), new Vector3(5, 30, 7));
        for (const [expected, actual] of placedCorners(world)) {
            expect(actual.asArray()).toEqual(expected.asArray().map((n) => expect.closeTo(n, 4)));
        }
    });

    // A projective world matrix, as CameraGizmo uses to draw a camera's frustum: the inverse of its projection
    // (see CameraGizmo._update)
    it("offsets a projective world matrix, such as a camera frustum's", () => {
        const inverseProjection = Matrix.Invert(Matrix.PerspectiveFovLH(0.8, 1.5, 0.5, 10));
        const world = inverseProjection.multiply(Matrix.RotationX(1.2)).multiply(Matrix.Translation(5, 30, 7));
        for (const [expected, actual] of placedCorners(world)) {
            expect(actual.asArray()).toEqual(expected.asArray().map((n) => expect.closeTo(n, 4)));
        }
    });

    // UniformBuffer._cacheMatrix can't skip an offset matrix, which gets a new update flag every time it's computed, so the override compares
    // the offset values with the ones the buffer holds: an unchanged matrix must not be written (and the buffer not uploaded) again
    describe("uniform buffer writes", () => {
        const eye = new Vector3();
        const view = Matrix.LookAtLH(new Vector3(100000, 5, 100000), new Vector3(100000, 0, 100100), Vector3.Up());
        const projection = Matrix.PerspectiveFovLH(0.8, 1.5, 0.5, 1000);
        const transform = view.multiply(projection);
        let engine: { frameId: number; uploads: number; gpu: Float32Array | null; [key: string]: any };
        let ubo: UniformBuffer;

        beforeEach(() => {
            eye.set(100000, 5, 100000);
            FloatingOriginCurrentScene.eyeAtCamera = true;
            const scene = { floatingOriginOffset: eye, getViewMatrix: () => view, getProjectionMatrix: () => projection, getTransformMatrix: () => transform } as any;
            FloatingOriginCurrentScene.getScene = () => scene;
            // A minimal engine that tracks its uniform buffers per frame as WebGPUEngine does, and records the uploads
            engine = {
                supportsUniformBuffers: true,
                frameId: 1,
                uploads: 0,
                gpu: null,
                _uniformBuffers: [],
                _features: { trackUbosInFrame: true, checkUbosContentBeforeUpload: true, uniformBufferHardCheckMatrix: false },
                createUniformBuffer: (data: Float32Array) => ({ data }),
                createDynamicUniformBuffer: (data: Float32Array) => ({ data }),
                updateUniformBuffer: (_buffer: any, data: Float32Array) => {
                    engine.uploads++;
                    engine.gpu = data.slice();
                },
                _releaseBuffer: () => true,
            };
            ubo = new UniformBuffer(engine as any, undefined, false, "floatingOrigin-test");
            for (const name of ["world", "view", "viewProjection", "worldView", "worldViewProjection", "u_World"]) {
                ubo.addUniform(name, 16);
            }
            ubo.create();
        });

        afterEach(() => {
            FloatingOriginCurrentScene.eyeAtCamera = true;
        });

        // Writes the matrices as a frame would and returns the number of uploads it caused
        function frame(writes: Array<[string, Matrix]>): number {
            engine.frameId++;
            const before = engine.uploads;
            for (const [name, matrix] of writes) {
                ubo.updateMatrix(name, matrix);
            }
            ubo.update();
            return engine.uploads - before;
        }

        function uploaded(name: string): number[] {
            const location = (ubo as any)._uniformLocations[name];
            return Array.from(engine.gpu!.subarray(location, location + 16));
        }

        it("doesn't upload an unchanged offset world matrix again", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            expect(frame([["world", world]])).toBe(1);
            expect(frame([["world", world]])).toBe(0);
            // A copy of the matrix, as an object rebuilt on every frame would send, has another update flag but the same values
            expect(frame([["world", world.clone()]])).toBe(0);
            expect(frame([["u_World", world]])).toBe(1);
            expect(frame([["u_World", world]])).toBe(0);
        });

        it("uploads the offset world matrix when the matrix or the offset changes", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            frame([["world", world]]);
            world.setTranslationFromFloats(100011, 0, 100020);
            expect(frame([["world", world]])).toBe(1);
            expect(uploaded("world")[12]).toBeCloseTo(11);
            eye.x += 1;
            expect(frame([["world", world]])).toBe(1);
            expect(uploaded("world")[12]).toBeCloseTo(10);
        });

        it("writes the offset matrix again after a raw write to the same uniform", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            frame([["world", world]]);
            const expected = uploaded("world");
            engine.frameId++;
            ubo.updateUniformDirectly("world", Matrix.Translation(1, 2, 3).asArray() as Float32Array);
            expect(uploaded("world")[12]).toBe(1);
            ubo.updateMatrix("world", world);
            ubo.update();
            expect(uploaded("world")).toEqual(expected);
        });

        // ShadowGenerator renders with the light's matrices, eyeAtCamera off, then restores the camera, which gives the scene's transform
        // matrix a new flag
        it("doesn't upload the camera matrices again after a shadow pass restores the same camera", () => {
            expect(
                frame([
                    ["view", view],
                    ["viewProjection", transform],
                ])
            ).toBe(1);
            FloatingOriginCurrentScene.eyeAtCamera = false;
            FloatingOriginCurrentScene.eyeAtCamera = true;
            transform.markAsUpdated();
            expect(
                frame([
                    ["view", view],
                    ["viewProjection", transform],
                ])
            ).toBe(0);
            projection.markAsUpdated();
            expect(
                frame([
                    ["view", view],
                    ["viewProjection", transform],
                ])
            ).toBe(0);
            // A camera that turned
            const turnedView = Matrix.LookAtLH(new Vector3(100000, 5, 100000), new Vector3(100010, 0, 100100), Vector3.Up());
            expect(
                frame([
                    ["view", turnedView],
                    ["viewProjection", transform],
                ])
            ).toBe(1);
        });

        // ShaderMaterial and NodeMaterial rebuild these matrices on every bind
        it("doesn't upload rebuilt world view and world view projection matrices whose values are unchanged", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            const writes = (): Array<[string, Matrix]> => [
                ["worldView", world.multiply(view)],
                ["worldViewProjection", world.multiply(transform)],
            ];
            expect(frame(writes())).toBe(1);
            expect(frame(writes())).toBe(0);
            world.setTranslationFromFloats(100012, 0, 100020);
            expect(frame(writes())).toBe(1);
        });
    });
});
