import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { Mesh } from "core/Meshes/mesh";
import { Observable } from "core/Misc/observable";
import { type TransformNode } from "core/Meshes/transformNode";
import {
    type IBasePhysicsCollisionEvent,
    type IPhysicsCollisionEvent,
    PhysicsEventType,
    PhysicsMotionType,
    PhysicsPrestepType,
    type PhysicsShapeParameters,
    PhysicsShapeType,
} from "core/Physics/v2/IPhysicsEnginePlugin";
import { HavokPlugin } from "core/Physics/v2/Plugins/havokPlugin";
import { PhysicsBody } from "core/Physics/v2/physicsBody";
import { PhysicsRaycastResult } from "core/Physics/physicsRaycastResult";
import { ProximityCastResult } from "core/Physics/proximityCastResult";
import { ShapeCastResult } from "core/Physics/shapeCastResult";
import { type IPhysicsPointProximityQuery } from "core/Physics/physicsPointProximityQuery";
import { type IPhysicsShapeProximityCastQuery } from "core/Physics/physicsShapeProximityCastQuery";
import { type IPhysicsShapeCastQuery } from "core/Physics/physicsShapeCastQuery";
import { FloatingOriginCurrentScene } from "core/Materials/floatingOriginMatrixOverrides";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface TestWorldRegion {
    world: bigint;
    floatingOrigin: Vector3;
    gravity: number[];
}

function createPlugin(worldRegions: TestWorldRegion[], initialBodyCounts: ReadonlyMap<bigint, number>) {
    const bodyCounts = new Map(initialBodyCounts);
    const executionOrder: string[] = [];
    const hknp = {
        HP_Body_GetAngularVelocity: vi.fn(() => [0, [0, 0, 0]]),
        HP_Body_GetLinearVelocity: vi.fn(() => [0, [0, 0, 0]]),
        HP_Body_GetWorldTransformOffset: vi.fn(() => [0, 0]),
        HP_Body_SetAngularVelocity: vi.fn(),
        HP_Body_SetLinearVelocity: vi.fn(),
        HP_Body_SetQTransform: vi.fn(),
        HP_World_AddBody: vi.fn((world: bigint) => {
            bodyCounts.set(world, (bodyCounts.get(world) ?? 0) + 1);
        }),
        HP_World_GetCollisionEvents: vi.fn(() => {
            executionOrder.push("collisions");
            return [0, 0];
        }),
        HP_World_GetNumBodies: vi.fn((world: bigint) => [0, bodyCounts.get(world) ?? 0]),
        HP_World_GetTriggerEvents: vi.fn(() => {
            executionOrder.push("triggers");
            return [0, 0];
        }),
        HP_World_Release: vi.fn(),
        HP_World_RemoveBody: vi.fn((world: bigint) => {
            bodyCounts.set(world, (bodyCounts.get(world) ?? 0) - 1);
        }),
        HP_World_SetIdealStepTime: vi.fn(),
        HP_World_Step: vi.fn(() => {
            executionOrder.push("step");
        }),
    };
    hknp.HP_World_Release.mockImplementation(() => {
        executionOrder.push("release");
    });
    const plugin = Object.assign(Object.create(HavokPlugin.prototype), {
        _hknp: hknp,
        _worldRegions: worldRegions,
        _worldRegionsPendingRelease: new Set(),
        _bodyCollisionObservable: new Map(),
        _bodyCollisionEndedObservable: new Map(),
        _bodies: new Map(),
        _fixedTimeStep: 1 / 60,
        _floatingOriginWorldRadius: 100_000,
        _disableWorldRegions: false,
        _useDeltaForWorldStep: false,
    }) as HavokPlugin;

    return { plugin, hknp, executionOrder };
}

function createBody(worldRegion: TestWorldRegion, bodyId: bigint = 1n): PhysicsBody {
    return {
        _pluginData: { hpBodyId: [bodyId], worldRegion },
        _pluginDataInstances: [],
    } as unknown as PhysicsBody;
}

// Gives the body the real dispose() of PhysicsBody, which removes it from the plugin and releases it.
function makeDisposable(plugin: HavokPlugin, body: PhysicsBody): PhysicsBody {
    return Object.assign(Object.setPrototypeOf(body, PhysicsBody.prototype) as PhysicsBody, {
        _isDisposed: false,
        _collisionCBEnabled: false,
        _collisionEndedCBEnabled: false,
        _nodeDisposeObserver: null,
        _physicsEngine: { removeBody: vi.fn() },
        _physicsPlugin: plugin,
        transformNode: {},
        shape: null,
    });
}

describe("HavokPlugin world region configuration", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("uses the default world when floating origin world regions are disabled", () => {
        const defaultWorld = 1n;
        const hknp = {
            HP_QueryCollector_Create: vi.fn(() => [0, 2n]),
            HP_World_Create: vi.fn(() => [0, defaultWorld]),
            HP_World_SetGravity: vi.fn(),
        };
        const plugin = new HavokPlugin(true, hknp, { disableWorldRegions: true });
        vi.spyOn(FloatingOriginCurrentScene, "getScene").mockReturnValue({ floatingOriginMode: true } as Scene);

        plugin.setGravity(new Vector3(0, -9.81, 0), new Vector3(200_000, 0, 0));

        expect(hknp.HP_World_Create).toHaveBeenCalledOnce();
        expect(hknp.HP_World_SetGravity).toHaveBeenCalledExactlyOnceWith(defaultWorld, [0, -9.81, 0]);
    });
});

describe("HavokPlugin world region lifecycle", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("releases a non-default world region when its last body is removed", () => {
        const defaultRegion = { world: 1n, floatingOrigin: Vector3.Zero(), gravity: [0, 0, 0] };
        const distantRegion = { world: 2n, floatingOrigin: new Vector3(200_000, 0, 0), gravity: [0, 0, 0] };
        const worldRegions = [defaultRegion, distantRegion];
        const { plugin, hknp, executionOrder } = createPlugin(worldRegions, new Map([[distantRegion.world, 1]]));

        plugin.removeBody(createBody(distantRegion));
        expect(hknp.HP_World_Release).not.toHaveBeenCalled();

        plugin.executeStep(1 / 60, []);

        expect(hknp.HP_World_Release).toHaveBeenCalledExactlyOnceWith(distantRegion.world);
        expect(worldRegions).toEqual([defaultRegion]);
        expect(executionOrder.at(-1)).toBe("release");
    });

    it("keeps a non-default world region while it still contains a body", () => {
        const defaultRegion = { world: 1n, floatingOrigin: Vector3.Zero(), gravity: [0, 0, 0] };
        const distantRegion = { world: 2n, floatingOrigin: new Vector3(200_000, 0, 0), gravity: [0, 0, 0] };
        const worldRegions = [defaultRegion, distantRegion];
        const { plugin, hknp } = createPlugin(worldRegions, new Map([[distantRegion.world, 2]]));

        plugin.removeBody(createBody(distantRegion));
        plugin.executeStep(1 / 60, []);

        expect(hknp.HP_World_Release).not.toHaveBeenCalled();
        expect(worldRegions).toEqual([defaultRegion, distantRegion]);
    });

    it("never releases the default world region", () => {
        const defaultRegion = { world: 1n, floatingOrigin: Vector3.Zero(), gravity: [0, 0, 0] };
        const worldRegions = [defaultRegion];
        const { plugin, hknp } = createPlugin(worldRegions, new Map([[defaultRegion.world, 1]]));

        plugin.removeBody(createBody(defaultRegion));
        plugin.executeStep(1 / 60, []);

        expect(hknp.HP_World_Release).not.toHaveBeenCalled();
        expect(worldRegions).toEqual([defaultRegion]);
    });

    it("releases an empty non-default region after a body teleports to another region", () => {
        const defaultRegion = { world: 1n, floatingOrigin: Vector3.Zero(), gravity: [0, 0, 0] };
        const previousRegion = { world: 2n, floatingOrigin: new Vector3(200_000, 0, 0), gravity: [0, 0, 0] };
        const destinationRegion = { world: 3n, floatingOrigin: new Vector3(500_000, 0, 0), gravity: [0, 0, 0] };
        const worldRegions = [defaultRegion, previousRegion, destinationRegion];
        const { plugin, hknp } = createPlugin(
            worldRegions,
            new Map([
                [previousRegion.world, 1],
                [destinationRegion.world, 0],
            ])
        );
        const transformNode = {
            parent: null,
            position: destinationRegion.floatingOrigin.clone(),
            rotation: Vector3.Zero(),
            rotationQuaternion: null,
        } as unknown as TransformNode;
        const body = {
            _pluginData: { hpBodyId: [1n], worldRegion: previousRegion },
            _pluginDataInstances: [],
            getPrestepType: () => PhysicsPrestepType.TELEPORT,
            numInstances: 0,
            transformNode,
        } as unknown as PhysicsBody;
        vi.spyOn(FloatingOriginCurrentScene, "getScene").mockReturnValue({ floatingOriginMode: true } as Scene);

        plugin.setPhysicsBodyTransformation(body, transformNode);

        expect(hknp.HP_World_Release).toHaveBeenCalledWith(previousRegion.world);
        expect(worldRegions).toEqual([defaultRegion, destinationRegion]);
        expect(body._pluginData.worldRegion).toBe(destinationRegion);
    });
});

describe("HavokPlugin queries with no available world region", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // Reproduces https://forum.babylonjs.com/t/havok-crash-in-raycast-worldregion-floatingorigin/63815
    // When the world regions array is empty (e.g. a query is issued after the plugin has been disposed,
    // which clears _worldRegions), reading `this._worldRegions[0].floatingOrigin` used to crash.
    it("does not crash when raycasting while the world regions array is empty", () => {
        const { plugin, hknp } = createPlugin([], new Map());
        const result = new PhysicsRaycastResult();

        expect(() => plugin.raycast(new Vector3(0, 0, 0), new Vector3(0, 0, 10), result)).not.toThrow();

        expect(result.hasHit).toBe(false);
        expect(hknp.HP_World_Release).not.toHaveBeenCalled();
    });

    it("populates every result of a multi-raycast with no hit when there is no world region", () => {
        const { plugin } = createPlugin([], new Map());
        const results = [new PhysicsRaycastResult(), new PhysicsRaycastResult()];

        expect(() => plugin.raycast(new Vector3(0, 0, 0), new Vector3(0, 0, 10), results)).not.toThrow();

        expect(results.every((r) => !r.hasHit)).toBe(true);
    });

    it("does not crash when a disposed plugin is raycasted", () => {
        const worldRegions = [{ world: 1n, floatingOrigin: Vector3.Zero(), gravity: [0, 0, 0] }];
        const { plugin } = createPlugin(worldRegions, new Map());
        // dispose() empties _worldRegions, mirroring the real teardown path.
        worldRegions.length = 0;
        const result = new PhysicsRaycastResult();

        expect(() => plugin.raycast(new Vector3(0, 0, 0), new Vector3(0, 0, 10), result)).not.toThrow();
        expect(result.hasHit).toBe(false);
    });

    // After dispose() the worlds are released and _worldRegions is cleared, but a body kept alive by the caller
    // still holds a stale worldRegion reference. Passing it as ignoreBody must NOT be used to query Havok, or we
    // would call into an already-released world handle. The mock hknp has no HP_World_CastRayWithCollector, so
    // reaching the native query would throw - not throwing proves we bailed out before touching Havok.
    it("does not query Havok when world regions are empty but ignoreBody carries a stale region", () => {
        const staleRegion = { world: 99n, floatingOrigin: new Vector3(1, 2, 3), gravity: [0, 0, 0] };
        const { plugin } = createPlugin([], new Map());
        const ignoreBody = { _pluginData: { hpBodyId: [7n], worldRegion: staleRegion } } as unknown as PhysicsBody;
        const result = new PhysicsRaycastResult();

        expect(() => plugin.raycast(new Vector3(0, 0, 0), new Vector3(0, 0, 10), result, { ignoreBody })).not.toThrow();
        expect(result.hasHit).toBe(false);
    });

    // The same disposal guard exists in pointProximity/shapeProximity/shapeCast. The mock hknp defines none of the
    // native query/collector functions, so if any of these methods reached the Havok call it would throw. Not
    // throwing (with and without a stale ignoreBody) proves each one bails out and leaves its result(s) in no-hit state.
    it("does not query Havok in pointProximity when world regions are empty", () => {
        const staleRegion = { world: 99n, floatingOrigin: new Vector3(1, 2, 3), gravity: [0, 0, 0] };
        const { plugin } = createPlugin([], new Map());
        const ignoreBody = { _pluginData: { hpBodyId: [7n], worldRegion: staleRegion } } as unknown as PhysicsBody;
        const result = new ProximityCastResult();

        const baseQuery = { position: new Vector3(0, 0, 0), maxDistance: 10, shouldHitTriggers: false };
        expect(() => plugin.pointProximity(baseQuery as unknown as IPhysicsPointProximityQuery, result)).not.toThrow();
        expect(result.hasHit).toBe(false);

        expect(() => plugin.pointProximity({ ...baseQuery, ignoreBody } as unknown as IPhysicsPointProximityQuery, result)).not.toThrow();
        expect(result.hasHit).toBe(false);
    });

    it("does not query Havok in shapeProximity when world regions are empty", () => {
        const staleRegion = { world: 99n, floatingOrigin: new Vector3(1, 2, 3), gravity: [0, 0, 0] };
        const { plugin } = createPlugin([], new Map());
        const ignoreBody = { _pluginData: { hpBodyId: [7n], worldRegion: staleRegion } } as unknown as PhysicsBody;
        const inputShapeResult = new ProximityCastResult();
        const hitShapeResult = new ProximityCastResult();

        const baseQuery = { shape: { _pluginData: 0 }, position: new Vector3(0, 0, 0), maxDistance: 10, shouldHitTriggers: false };
        expect(() => plugin.shapeProximity(baseQuery as unknown as IPhysicsShapeProximityCastQuery, inputShapeResult, hitShapeResult)).not.toThrow();
        expect(() => plugin.shapeProximity({ ...baseQuery, ignoreBody } as unknown as IPhysicsShapeProximityCastQuery, inputShapeResult, hitShapeResult)).not.toThrow();
        expect(inputShapeResult.hasHit).toBe(false);
        expect(hitShapeResult.hasHit).toBe(false);
    });

    it("does not query Havok in shapeCast when world regions are empty", () => {
        const staleRegion = { world: 99n, floatingOrigin: new Vector3(1, 2, 3), gravity: [0, 0, 0] };
        const { plugin } = createPlugin([], new Map());
        const ignoreBody = { _pluginData: { hpBodyId: [7n], worldRegion: staleRegion } } as unknown as PhysicsBody;
        const inputShapeResult = new ShapeCastResult();
        const hitShapeResult = new ShapeCastResult();

        const baseQuery = { shape: { _pluginData: 0 }, startPosition: new Vector3(0, 0, 0), endPosition: new Vector3(0, 0, 10), shouldHitTriggers: false };
        expect(() => plugin.shapeCast(baseQuery as unknown as IPhysicsShapeCastQuery, inputShapeResult, hitShapeResult)).not.toThrow();
        expect(() => plugin.shapeCast({ ...baseQuery, ignoreBody } as unknown as IPhysicsShapeCastQuery, inputShapeResult, hitShapeResult)).not.toThrow();
        expect(inputShapeResult.hasHit).toBe(false);
        expect(hitShapeResult.hasHit).toBe(false);
    });
});

describe("HavokPlugin per-body collision observables", () => {
    const eventType = {
        COLLISION_STARTED: { value: 1 },
        COLLISION_CONTINUED: { value: 2 },
        COLLISION_FINISHED: { value: 4 },
    };
    const region = { world: 1n, floatingOrigin: Vector3.Zero(), gravity: [0, 0, 0] };

    // One collision event of the given type between a body with id 1 and a body with id 2.
    function createCollision(nativeType: number) {
        const { plugin, hknp } = createPlugin([region], new Map([[region.world, 2]]));
        const buffer = new ArrayBuffer(256);
        const eventAddress = 8;
        const event = new Int32Array(buffer, eventAddress);
        // Type, body A id and body B id, at the offsets CollisionEvent.readToRef reads.
        event[0] = nativeType;
        event[2] = 1;
        event[18] = 2;
        hknp.HP_World_GetCollisionEvents.mockReturnValue([0, eventAddress]);
        Object.assign(hknp, { EventType: eventType, HEAPU8: { buffer }, HP_Body_Release: vi.fn(), HP_World_GetNextCollisionEvent: vi.fn(() => 0) });
        const onCollisionObservable = new Observable<IPhysicsCollisionEvent>();
        const onCollisionEndedObservable = new Observable<IBasePhysicsCollisionEvent>();
        Object.assign(plugin, { world: region.world, onCollisionObservable, onCollisionEndedObservable, _tmpVec3: [new Vector3()] });
        const bodyA = createBody(region, 1n);
        const bodyB = createBody(region, 2n);
        plugin["_bodies"].set(1n, { body: bodyA, index: 0 });
        plugin["_bodies"].set(2n, { body: bodyB, index: 0 });
        return { plugin, bodyA, bodyB, onCollisionObservable, onCollisionEndedObservable };
    }

    it.each([
        ["started", eventType.COLLISION_STARTED.value, []],
        ["continued", eventType.COLLISION_CONTINUED.value, []],
        ["finished", eventType.COLLISION_FINISHED.value, [PhysicsEventType.COLLISION_FINISHED]],
    ])("notifies the collision ended observable only when a collision finishes (%s event)", (_, nativeType, expected) => {
        const { plugin, bodyA } = createCollision(nativeType);
        const received: string[] = [];
        plugin.getCollisionEndedObservable(bodyA).add((collision) => received.push(collision.type));

        plugin["_notifyCollisions"]();

        expect(received).toEqual(expected);
    });

    it.each([
        ["started", eventType.COLLISION_STARTED.value, PhysicsEventType.COLLISION_FINISHED, 2, 0],
        ["finished", eventType.COLLISION_FINISHED.value, PhysicsEventType.COLLISION_STARTED, 0, 2],
    ])("routes a %s event by its reported type when a world observer rewrites the payload", (_, nativeType, rewrittenType, collisions, ended) => {
        const { plugin, bodyA, bodyB, onCollisionObservable, onCollisionEndedObservable } = createCollision(nativeType);
        onCollisionObservable.add((collision) => (collision.type = rewrittenType));
        onCollisionEndedObservable.add((collision) => (collision.type = rewrittenType));
        const onCollision = vi.fn();
        const onCollisionEnded = vi.fn();
        for (const body of [bodyA, bodyB]) {
            plugin.getCollisionObservable(body).add(onCollision);
            plugin.getCollisionEndedObservable(body).add(onCollisionEnded);
        }

        plugin["_notifyCollisions"]();

        expect(onCollision).toHaveBeenCalledTimes(collisions);
        expect(onCollisionEnded).toHaveBeenCalledTimes(ended);
    });

    const bodyObservables = [
        ["started", eventType.COLLISION_STARTED.value, (plugin: HavokPlugin, body: PhysicsBody) => plugin.getCollisionObservable(body) as Observable<IBasePhysicsCollisionEvent>],
        ["finished", eventType.COLLISION_FINISHED.value, (plugin: HavokPlugin, body: PhysicsBody) => plugin.getCollisionEndedObservable(body)],
    ] as const;

    it.each(bodyObservables)("does not notify a body that the observer of the other body disposes (%s event)", (_, nativeType, getObservable) => {
        const { plugin, bodyA, bodyB } = createCollision(nativeType);
        makeDisposable(plugin, bodyB);
        const onA = vi.fn(() => bodyB.dispose());
        const onB = vi.fn();
        getObservable(plugin, bodyA).add(onA);
        getObservable(plugin, bodyB).add(onB);

        plugin["_notifyCollisions"]();

        expect(onA).toHaveBeenCalledTimes(1);
        expect(onB).not.toHaveBeenCalled();
    });

    it.each(bodyObservables)("does not notify a body that takes over an id while the event is dispatched (%s event)", (_, nativeType, getObservable) => {
        const { plugin, bodyA, bodyB, onCollisionObservable, onCollisionEndedObservable } = createCollision(nativeType);
        const onReplacement = vi.fn();
        const replaceBodies = () => {
            for (const [id, body] of [
                [1n, bodyA],
                [2n, bodyB],
            ] as const) {
                plugin.removeBody(body);
                const replacement = createBody(region, id);
                plugin["_bodies"].set(id, { body: replacement, index: 0 });
                getObservable(plugin, replacement).add(onReplacement);
            }
        };
        onCollisionObservable.add(replaceBodies);
        onCollisionEndedObservable.add(replaceBodies);
        getObservable(plugin, bodyA).add(vi.fn());
        getObservable(plugin, bodyB).add(vi.fn());

        plugin["_notifyCollisions"]();

        expect(onReplacement).not.toHaveBeenCalled();
    });

    it("drops the observables of a removed body", () => {
        const { plugin } = createPlugin([region], new Map([[region.world, 1]]));
        const body = createBody(region);
        const collisionObservable = plugin.getCollisionObservable(body);
        const collisionEndedObservable = plugin.getCollisionEndedObservable(body);

        plugin.removeBody(body);

        // Havok reuses the ids of released bodies, so the same id stands for the next body here.
        expect(plugin.getCollisionObservable(body)).not.toBe(collisionObservable);
        expect(plugin.getCollisionEndedObservable(body)).not.toBe(collisionEndedObservable);
    });

    it("drops the observables of removed thin instances", () => {
        const { plugin, hknp } = createPlugin([region], new Map([[region.world, 2]]));
        Object.assign(hknp, { HP_Body_Release: vi.fn() });
        vi.spyOn(plugin, "getMotionType").mockReturnValue(PhysicsMotionType.STATIC);
        vi.spyOn(plugin as any, "_createOrUpdateBodyInstances").mockImplementation(() => {});
        const body = {
            _pluginDataInstances: [
                { hpBodyId: [1n], worldRegion: region },
                { hpBodyId: [2n], worldRegion: region },
            ],
        } as unknown as PhysicsBody;
        const mesh = { _thinInstanceDataStorage: { instancesCount: 1, matrixData: new Float32Array(16) } } as unknown as Mesh;
        const keptObservable = plugin.getCollisionEndedObservable(body, 0);
        plugin.getCollisionObservable(body, 1);
        plugin.getCollisionEndedObservable(body, 1);

        plugin.updateBodyInstances(body, mesh);

        expect([...plugin["_bodyCollisionObservable"].keys()]).toEqual([]);
        expect([...plugin["_bodyCollisionEndedObservable"].values()]).toEqual([keptObservable]);
    });
});

describe("HavokPlugin setShape", () => {
    const shape = { _pluginData: BigInt(7) } as any;

    // a body over a mesh that has this many thin instances now, whatever it had when the body was created
    function createBody(thinInstances: number, pluginData: any, pluginDataInstances: any[]): PhysicsBody {
        const transformNode = Object.create(Mesh.prototype);
        Object.defineProperty(transformNode, "_thinInstanceDataStorage", { value: { matrixData: new Float32Array(16 * thinInstances), instancesCount: thinInstances } });
        return { transformNode, _pluginData: pluginData, _pluginDataInstances: pluginDataInstances } as any;
    }

    function setShape(body: PhysicsBody) {
        const hknp = { HP_Body_SetShape: vi.fn() };
        const plugin = Object.assign(Object.create(HavokPlugin.prototype), { _hknp: hknp, _internalUpdateMassProperties: vi.fn() }) as HavokPlugin;
        plugin.setShape(body, shape);
        return hknp.HP_Body_SetShape.mock.calls;
    }

    it("sets the shape of a body whose mesh got thin instances after the body was created", () => {
        expect(setShape(createBody(2, { hpBodyId: BigInt(1) }, []))).toEqual([[BigInt(1), BigInt(7)]]);
    });

    it("sets the shape of the instances the body holds when its mesh got more thin instances", () => {
        expect(setShape(createBody(3, undefined, [{ hpBodyId: BigInt(1) }, { hpBodyId: BigInt(2) }]))).toEqual([
            [BigInt(1), BigInt(7)],
            [BigInt(2), BigInt(7)],
        ]);
    });

    it("sets the shape of a body that kept its own Havok body when it gained instances, each with its mass", () => {
        const calls: string[] = [];
        const plugin = Object.assign(Object.create(HavokPlugin.prototype), {
            _hknp: { HP_Body_SetShape: (id: bigint) => calls.push(`shape ${id}`) },
            _internalUpdateMassProperties: (pluginData: any) => calls.push(`mass ${pluginData.hpBodyId}`),
        }) as HavokPlugin;
        plugin.setShape(createBody(0, { hpBodyId: BigInt(1) }, [{ hpBodyId: BigInt(2) }, { hpBodyId: BigInt(3) }]), shape);
        expect(calls).toEqual(["shape 1", "mass 1", "shape 2", "mass 2", "shape 3", "mass 3"]);
    });

    it("does nothing for a body that holds no Havok body", () => {
        expect(setShape(createBody(0, undefined, []))).toEqual([]);
        expect(setShape(createBody(2, null, []))).toEqual([]);
    });
});

describe("HavokPlugin mesh shapes", () => {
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

    function createTriangles(mesh: Mesh): number[] {
        let triangles: number[] = [];
        const hknp = {
            HEAPU8: new Uint8Array(1024),
            _malloc: vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(512),
            _free: vi.fn(),
            HP_Shape_CreateMesh: vi.fn((_vertices: number, _numVertices: number, offset: number, numTriangles: number) => {
                triangles = Array.from(new Int32Array(hknp.HEAPU8.buffer, offset, numTriangles * 3));
                return [0, [1n]];
            }),
        };
        const plugin = Object.assign(Object.create(HavokPlugin.prototype), { _hknp: hknp, _shapes: new Map() }) as HavokPlugin;
        plugin.initShape({} as any, PhysicsShapeType.MESH, { mesh });
        return triangles;
    }

    // Two triangles like the glTF loader creates them for a primitive without indices
    function createUnindexedMesh(): Mesh {
        const mesh = new Mesh("floor", scene);
        mesh.isUnIndexed = true;
        mesh.setVerticesData("position", [0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0]);
        return mesh;
    }

    it("has the triangles of a mesh without an index buffer", () => {
        expect(createTriangles(createUnindexedMesh())).toEqual([2, 1, 0, 5, 4, 3]);
    });

    it("has no triangles for a point cloud", () => {
        const mesh = createUnindexedMesh();
        mesh.material = new StandardMaterial("points", scene);
        mesh.material.fillMode = Material.PointListDrawMode;

        expect(createTriangles(mesh)).toEqual([]);
    });
});

describe("HavokPlugin height fields", () => {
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

    // Creates the shape and returns its samples, where Havok places them for a square grid
    function createHeightField(parameters: PhysicsShapeParameters): Vector3[] {
        const samples: Vector3[] = [];
        const hknp = {
            HEAPU8: new Uint8Array(1024),
            _malloc: vi.fn(() => 0),
            _free: vi.fn(),
            HP_Shape_CreateHeightField: vi.fn((numX: number, numZ: number, scale: number[], offset: number) => {
                expect(numX).toBe(numZ);
                const heights = new Float32Array(hknp.HEAPU8.buffer, offset, numX * numZ);
                heights.forEach((height, index) => {
                    const x = (Math.floor(index / numX) - (numX - 1) / 2) * scale[0];
                    const z = ((index % numX) - (numZ - 1) / 2) * scale[2];
                    samples.push(new Vector3(x, height * scale[1], z));
                });
                return [0, [1n]];
            }),
        };
        const plugin = Object.assign(Object.create(HavokPlugin.prototype), { _hknp: hknp, _shapes: new Map() }) as HavokPlugin;
        plugin.initShape({} as any, PhysicsShapeType.HEIGHTFIELD, parameters);
        return samples;
    }

    it.each([
        { name: "whose lowest point is above its origin", width: 4, height: 4, subdivisionsX: 4, subdivisionsY: 4, lowest: 5 },
        { name: "whose lowest point is below its origin", width: 4, height: 4, subdivisionsX: 4, subdivisionsY: 4, lowest: -5 },
        { name: "that is wider than deep", width: 8, height: 4, subdivisionsX: 4, subdivisionsY: 4, lowest: 0 },
        { name: "that is deeper than wide", width: 4, height: 8, subdivisionsX: 4, subdivisionsY: 4, lowest: 0 },
        { name: "with more subdivisions along X", width: 4, height: 4, subdivisionsX: 4, subdivisionsY: 2, lowest: 0 },
        { name: "with more subdivisions along Z", width: 4, height: 4, subdivisionsX: 2, subdivisionsY: 4, lowest: 0 },
        {
            name: "that is moved, rotated and scaled",
            width: 4,
            height: 4,
            subdivisionsX: 4,
            subdivisionsY: 4,
            lowest: 1,
            position: [3, 4, 5],
            angle: Math.PI / 6,
            scaling: [2, 3, 0.5],
        },
    ])("follows the surface of a ground $name", ({ width, height, subdivisionsX, subdivisionsY, lowest, position = [0, 0, 0], angle = 0, scaling = [1, 1, 1] }) => {
        // Only bends where there are vertices for every subdivision used here
        const heightAt = (x: number, z: number) => lowest + 3 * Math.abs(x) + 2 * x + 5 * Math.abs(z) - z;
        const ground = CreateGround("ground", { width, height, subdivisionsX, subdivisionsY, updatable: true }, scene);
        ground.updateMeshPositions((positions) => {
            for (let i = 0; i < positions.length; i += 3) {
                positions[i + 1] = heightAt(positions[i], positions[i + 2]);
            }
        });
        ground.refreshBoundingInfo();
        ground.position.fromArray(position);
        ground.rotation.y = angle;
        ground.scaling.fromArray(scaling);

        const samples = createHeightField({ groundMesh: ground });

        const numSamples = Math.max(subdivisionsX, subdivisionsY) + 1;
        expect(samples).toHaveLength(numSamples * numSamples);
        expect(Math.max(...samples.map((sample) => sample.x))).toBeCloseTo((width / 2) * scaling[0], 4);
        expect(Math.max(...samples.map((sample) => sample.z))).toBeCloseTo((height / 2) * scaling[2], 4);
        for (const sample of samples) {
            expect(sample.y).toBeCloseTo(heightAt(sample.x / scaling[0], sample.z / scaling[2]) * scaling[1], 4);
        }
    });

    it("reads the given heights in rows along X, from the largest Z to the smallest", () => {
        const samples = createHeightField({
            heightFieldSizeX: 2,
            heightFieldSizeZ: 2,
            numHeightFieldSamplesX: 3,
            numHeightFieldSamplesZ: 2,
            heightFieldData: new Float32Array([1, 2, 3, 5, 6, 7]),
        });

        const heightsAt = (z: number) => samples.filter((sample) => sample.z === z).map((sample) => sample.y);
        expect(heightsAt(1)).toEqual([1, 2, 3]);
        expect(heightsAt(0)).toEqual([3, 4, 5]);
        expect(heightsAt(-1)).toEqual([5, 6, 7]);
    });
});
