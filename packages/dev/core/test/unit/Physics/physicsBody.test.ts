import { NullEngine } from "core/Engines/nullEngine";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
import { type PhysicsAffectedBodyWithData, PhysicsHelper } from "core/Physics/physicsHelper";
import { PhysicsMotionType } from "core/Physics/v2/IPhysicsEnginePlugin";
import { HavokPlugin } from "core/Physics/v2/Plugins/havokPlugin";
import { PhysicsBody } from "core/Physics/v2/physicsBody";
import { type PhysicsShape } from "core/Physics/v2/physicsShape";
import "core/Physics/joinedPhysicsEngineComponent";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("PhysicsBody", () => {
    let engine: NullEngine;
    let scene: Scene;
    let parent: TransformNode;
    let box: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);

        const plugin = Object.assign(Object.create(HavokPlugin.prototype), {
            // The bounding box of a shape is the one of a box of 2 x 4 x 6
            _hknp: {
                HP_Shape_GetBoundingBox: () => [
                    0,
                    [
                        [-1, -2, -3],
                        [1, 2, 3],
                    ],
                ],
            },
            setGravity: vi.fn(),
            initBody: vi.fn(),
            setShape: vi.fn(),
            removeBody: vi.fn(),
            disposeBody: vi.fn(),
            dispose: vi.fn(),
            applyImpulse: vi.fn(),
            getMotionType: () => PhysicsMotionType.DYNAMIC,
            getMassProperties: () => ({ mass: 1 }),
        });
        scene.enablePhysics(new Vector3(0, -9.81, 0), plugin);

        // The parent the glTF loader adds in a left-handed scene
        parent = new TransformNode("__root__", scene);
        parent.rotationQuaternion = new Quaternion(0, 1, 0, 0);
        parent.scaling.z = -1;
        box = CreateBox("box", { width: 1, height: 1, depth: 1 }, scene);
        box.position.set(10, 1, 2);
        box.scaling.set(2, 4, 6);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function createBody(): PhysicsBody {
        const body = new PhysicsBody(box, PhysicsMotionType.DYNAMIC, false, scene);
        body.shape = { _pluginData: 1n } as unknown as PhysicsShape;
        return body;
    }

    function round(vector: Vector3): number[] {
        return vector.asArray().map((value) => Math.round(value * 10000) / 10000);
    }

    function getBounds(body: PhysicsBody) {
        const { minimumWorld, maximumWorld } = body.getBoundingBox();
        return { minimum: round(minimumWorld), maximum: round(maximumWorld) };
    }

    it("has the center of a node without a parent", () => {
        expect(createBody().getObjectCenterWorld().asArray()).toEqual([10, 1, 2]);
    });

    it("has the world center of a node with a parent, also after the node moved", () => {
        box.parent = parent;
        const body = createBody();
        expect(round(body.getObjectCenterWorld())).toEqual([-10, 1, 2]);

        // As the plugin does after a step
        box.position.x = 12;
        expect(round(body.getObjectCenterWorld())).toEqual([-12, 1, 2]);
    });

    it("removes its shape from the plugin when the shape is set to null", () => {
        const body = createBody();
        const setShape = vi.mocked(body["_physicsPlugin"].setShape).mockClear();

        body.shape = null;

        expect(body.shape).toBeNull();
        expect(setShape).toHaveBeenCalledExactlyOnceWith(body, null);
    });

    it("applies the scaling of the node to its bounding box only once", () => {
        expect(getBounds(createBody())).toEqual({ minimum: [9, -1, -1], maximum: [11, 3, 5] });
    });

    it("has the world bounding box of a node with a parent", () => {
        box.parent = parent;
        box.rotation.y = Math.PI / 2;
        // The depth is along X
        expect(getBounds(createBody())).toEqual({ minimum: [-13, -1, 1], maximum: [-7, 3, 3] });
    });

    it("is affected by an explosion next to a node with a parent", () => {
        box.parent = parent;
        const body = createBody();
        const affected: PhysicsAffectedBodyWithData[] = [];
        const affectedBodiesCallback = (bodies: PhysicsAffectedBodyWithData[]) => affected.push(...bodies);
        const helper = new PhysicsHelper(scene);

        helper.applyRadialExplosionImpulse(new Vector3(9, 1, 2), { radius: 3, strength: 5, affectedBodiesCallback } as any);
        expect(affected).toHaveLength(0);

        helper.applyRadialExplosionImpulse(new Vector3(-9, 1, 2), { radius: 3, strength: 5, affectedBodiesCallback } as any);
        expect(affected.map((data) => data.body)).toEqual([body]);
        expect(affected[0].hitData.force.x).toBeCloseTo(-5, 5);
    });
});
