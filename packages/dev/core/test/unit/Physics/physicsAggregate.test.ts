import { NullEngine } from "core/Engines/nullEngine";
import { Matrix, Quaternion, Vector3 } from "core/Maths/math.vector";
import { CreateCylinder } from "core/Meshes/Builders/cylinderBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
import { type IPhysicsEnginePluginV2, type PhysicsShapeParameters, PhysicsShapeType } from "core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsAggregate, type PhysicsAggregateParameters } from "core/Physics/v2/physicsAggregate";
import "core/Physics/joinedPhysicsEngineComponent";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("PhysicsAggregate", () => {
    let engine: NullEngine;
    let scene: Scene;
    let initBody: ReturnType<typeof vi.fn>;
    let initShape: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        initBody = vi.fn();
        initShape = vi.fn();
        const stub = { name: "StubPlugin", getPluginVersion: () => 2, getTimeStep: () => 1 / 60, initBody, initShape };
        // Accepts every other call, so the aggregate can be built without a physics backend
        const plugin = new Proxy(stub, { get: (target, prop) => target[prop as keyof typeof target] ?? (() => undefined) });
        scene.enablePhysics(new Vector3(0, -9.81, 0), plugin as unknown as IPhysicsEnginePluginV2);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // The parent the glTF loader adds in a left-handed scene
    function createMirroredRoot(): TransformNode {
        const root = new TransformNode("__root__", scene);
        root.rotationQuaternion = new Quaternion(0, 1, 0, 0);
        root.scaling.z = -1;
        return root;
    }

    // Creates the aggregate and returns the shape the plugin gets, with its ends in world space
    function createAggregate(mesh: Mesh, type: PhysicsShapeType, options: PhysicsAggregateParameters = { mass: 0 }) {
        new PhysicsAggregate(mesh, type, options, scene);
        const [, , position, orientation] = initBody.mock.lastCall as [unknown, unknown, Vector3, Quaternion];
        const { pointA, pointB, radius } = initShape.mock.lastCall![2] as Required<PhysicsShapeParameters>;
        const bodyToWorld = Matrix.Compose(Vector3.One(), orientation, position);
        const ends = [pointA, pointB]
            .map((point) => Vector3.TransformCoordinates(point, bodyToWorld).asArray())
            .map((point) => point.map((value) => Math.round(value * 10000) / 10000 + 0))
            .sort((a, b) => a[1] - b[1]);
        return { ends, radius };
    }

    describe.each([
        { name: "capsule", type: PhysicsShapeType.CAPSULE, inset: 0.5 },
        { name: "cylinder", type: PhysicsShapeType.CYLINDER, inset: 0 },
    ])("of type $name", ({ type, inset }) => {
        let mesh: Mesh;

        beforeEach(() => {
            mesh = CreateCylinder("mesh", { height: 3, diameter: 1 }, scene);
            mesh.position.set(5, 0, 7);
        });

        it("covers a mesh centered on its origin", () => {
            const { ends, radius } = createAggregate(mesh, type);

            expect(radius).toBeCloseTo(0.5, 5);
            expect(ends).toEqual([
                [5, -1.5 + inset, 7],
                [5, 1.5 - inset, 7],
            ]);
        });

        it("covers a mesh with a mirrored parent", () => {
            mesh.parent = createMirroredRoot();
            const { ends } = createAggregate(mesh, type);

            expect(ends).toEqual([
                [-5, -1.5 + inset, 7],
                [-5, 1.5 - inset, 7],
            ]);
        });

        it("covers a mesh whose vertices are not centered on its origin", () => {
            mesh.bakeTransformIntoVertices(Matrix.Translation(2, 1.5, 3));
            const { ends } = createAggregate(mesh, type);

            expect(ends).toEqual([
                [7, inset, 10],
                [7, 3 - inset, 10],
            ]);
        });

        it("covers a scaled mesh that is off its origin and has a mirrored parent", () => {
            mesh.bakeTransformIntoVertices(Matrix.Translation(2, 1.5, 3));
            mesh.scaling.setAll(2);
            mesh.parent = createMirroredRoot();
            const { ends, radius } = createAggregate(mesh, type);

            expect(radius).toBeCloseTo(1, 5);
            expect(ends).toEqual([
                [-9, 2 * inset, 13],
                [-9, 6 - 2 * inset, 13],
            ]);
        });

        it("keeps the ends given in the options", () => {
            const { ends } = createAggregate(mesh, type, { mass: 0, pointA: new Vector3(0, -1, 0), pointB: new Vector3(0, 0, 0) });

            expect(ends).toEqual([
                [5, -1, 7],
                [5, 0, 7],
            ]);
        });
    });
});
