import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/standardMaterial";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import { Mesh } from "core/Meshes/mesh";
import "core/Physics/joinedPhysicsEngineComponent";
import { type IPhysicsEnginePlugin } from "core/Physics/v1/IPhysicsEnginePlugin";
import "core/Physics/v1/physicsEngineComponent";
import { PhysicsImpostor } from "core/Physics/v1/physicsImpostor";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Plugin stub, so the impostors can be created without a physics backend.
function CreatePlugin() {
    return {
        getPluginVersion: () => 1,
        isSupported: () => true,
        setGravity: vi.fn(),
        setTimeStep: vi.fn(),
        generatePhysicsBody: vi.fn(),
        removePhysicsBody: vi.fn(),
        dispose: vi.fn(),
    } as unknown as IPhysicsEnginePlugin;
}

function GetParams(impostor: PhysicsImpostor) {
    return { mass: impostor.getParam("mass"), friction: impostor.getParam("friction"), restitution: impostor.getParam("restitution") };
}

describe("PhysicsImpostor serialization", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.enablePhysics(null, CreatePlugin());
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("keeps the mass, friction and restitution of a mesh and its instances", () => {
        const boxParams = { mass: 5, friction: 0.3, restitution: 0.9 };
        const instanceParams = { mass: 0, friction: 0.4, restitution: 0.7 };
        const box = CreateBox("box", {}, scene);
        box.physicsImpostor = new PhysicsImpostor(box, PhysicsImpostor.BoxImpostor, { ...boxParams }, scene);
        const instance = box.createInstance("instance");
        instance.physicsImpostor = new PhysicsImpostor(instance, PhysicsImpostor.BoxImpostor, { ...instanceParams }, scene);

        const parsed = Mesh.Parse(box.serialize(), scene, "");

        expect(GetParams(parsed.physicsImpostor!)).toEqual(boxParams);
        expect(GetParams(parsed.instances[0].physicsImpostor!)).toEqual(instanceParams);
    });
});
