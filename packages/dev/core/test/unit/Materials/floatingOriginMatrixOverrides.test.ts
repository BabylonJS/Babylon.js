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

    // A uniform buffer only writes a matrix whose update flag it has not stored yet (UniformBuffer._cacheMatrix), so the offset matrix
    // must keep its flag while nothing it depends on changes, and get a new one when something does
    describe("update flags", () => {
        const eye = new Vector3();
        const view = Matrix.LookAtLH(new Vector3(100000, 5, 100000), new Vector3(100000, 0, 100100), Vector3.Up());
        const projection = Matrix.PerspectiveFovLH(0.8, 1.5, 0.5, 1000);
        const transform = view.multiply(projection);

        beforeEach(() => {
            eye.set(100000, 5, 100000);
            FloatingOriginCurrentScene.eyeAtCamera = true;
            const scene = { floatingOriginOffset: eye, getViewMatrix: () => view, getProjectionMatrix: () => projection, getTransformMatrix: () => transform } as any;
            FloatingOriginCurrentScene.getScene = () => scene;
        });

        afterEach(() => {
            FloatingOriginCurrentScene.eyeAtCamera = true;
        });

        // The update flag and the values of the matrix as the floating origin override hands it on to the uniform buffer
        function sent(uniformName: string, matrix: Matrix): { flag: number; values: number[] } {
            let result: { flag: number; values: number[] } | null = null;
            const ubo = Object.create(UniformBuffer.prototype);
            ubo._updateMatrixForUniformOverride = (_name: string, offsetMatrix: Matrix) => {
                result = { flag: offsetMatrix.updateFlag, values: Array.from(offsetMatrix.asArray()) };
            };
            ubo._updateMatrixForUniform(uniformName, matrix);
            return result!;
        }

        it("keeps the flag of an offset world matrix while the matrix and the offset are unchanged", () => {
            const worldA = Matrix.Translation(100010, 0, 100020);
            const worldB = Matrix.Translation(100030, 0, 100040);
            const firstA = sent("world", worldA);
            const firstB = sent("world", worldB);
            expect(firstA.flag).not.toBe(firstB.flag);
            expect(sent("world", worldA)).toEqual(firstA);
            expect(sent("world", worldB)).toEqual(firstB);
            // A node material block's world matrix is the same offset world matrix
            expect(sent("u_World", worldA)).toEqual(firstA);
        });

        it("gives the offset world matrix a new flag when the matrix changes", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            const first = sent("world", world);
            world.setTranslationFromFloats(100011, 0, 100020);
            const second = sent("world", world);
            expect(second.flag).not.toBe(first.flag);
            expect(second.values[12]).toBeCloseTo(11);
        });

        it("gives the offset world matrix a new flag when the offset changes", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            const first = sent("world", world);
            eye.x += 1;
            const second = sent("world", world);
            expect(second.flag).not.toBe(first.flag);
            expect(second.values[12]).toBeCloseTo(9);
        });

        it("gives the offset view matrix a new flag when the eye is no longer at the camera", () => {
            const lightView = Matrix.LookAtLH(new Vector3(100050, 80, 100050), new Vector3(100000, 0, 100100), Vector3.Up());
            const first = sent("view", lightView);
            expect(sent("view", lightView)).toEqual(first);
            FloatingOriginCurrentScene.eyeAtCamera = false;
            const second = sent("view", lightView);
            expect(second.flag).not.toBe(first.flag);
            expect(second.values).not.toEqual(first.values);
        });

        // ShadowGenerator turns eyeAtCamera off and back on around every shadow map render
        it("keeps the flag of an offset world matrix while the eye mode switches", () => {
            const world = Matrix.Translation(100010, 0, 100020);
            const first = sent("world", world);
            FloatingOriginCurrentScene.eyeAtCamera = false;
            expect(sent("world", world)).toEqual(first);
            FloatingOriginCurrentScene.eyeAtCamera = true;
            expect(sent("world", world)).toEqual(first);
        });

        it("gives the offset view matrix its flag back when the eye returns to the camera", () => {
            const lightView = Matrix.LookAtLH(new Vector3(100050, 80, 100050), new Vector3(100000, 0, 100100), Vector3.Up());
            const atCamera = sent("view", lightView);
            FloatingOriginCurrentScene.eyeAtCamera = false;
            const notAtCamera = sent("view", lightView);
            expect(notAtCamera.flag).not.toBe(atCamera.flag);
            FloatingOriginCurrentScene.eyeAtCamera = true;
            expect(sent("view", lightView)).toEqual(atCamera);
            FloatingOriginCurrentScene.eyeAtCamera = false;
            expect(sent("view", lightView)).toEqual(notAtCamera);
        });

        it("keeps the flags of many offset world matrices from one frame to the next", () => {
            const worlds: Matrix[] = [];
            for (let i = 0; i < 10000; i++) {
                worlds.push(Matrix.Translation(100000 + i, 0, 100000));
            }
            const firstFrame = worlds.map((world) => sent("world", world).flag);
            const secondFrame = worlds.map((world) => sent("world", world).flag);
            expect(new Set(firstFrame).size).toBe(worlds.length);
            expect(secondFrame).toEqual(firstFrame);
        });

        it("keeps the flag of the offset view projection matrix until the camera or the offset changes", () => {
            const first = sent("viewProjection", transform);
            expect(sent("viewProjection", transform)).toEqual(first);
            projection.markAsUpdated();
            const afterCamera = sent("viewProjection", transform);
            expect(afterCamera.flag).not.toBe(first.flag);
            expect(sent("viewProjection", transform)).toEqual(afterCamera);
            eye.z += 1;
            expect(sent("viewProjection", transform).flag).not.toBe(afterCamera.flag);
        });

        it("keeps the flag of an offset world view projection matrix until the camera changes", () => {
            const worldViewProjection = Matrix.Translation(100010, 0, 100020).multiply(transform);
            const first = sent("worldViewProjection", worldViewProjection);
            expect(sent("worldViewProjection", worldViewProjection)).toEqual(first);
            view.markAsUpdated();
            expect(sent("worldViewProjection", worldViewProjection).flag).not.toBe(first.flag);
        });
    });
});
