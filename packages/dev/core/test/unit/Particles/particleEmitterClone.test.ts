import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { type Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { CustomParticleEmitter } from "core/Particles/EmitterTypes/customParticleEmitter";
import { MeshParticleEmitter } from "core/Particles/EmitterTypes/meshParticleEmitter";
import { GPUParticleSystem } from "core/Particles/gpuParticleSystem";
import { type Particle } from "core/Particles/particle";
import { ParticleSystem } from "core/Particles/particleSystem";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";

import "core/Meshes/instancedMesh";
import "core/Particles/webgl2ParticleSystem";
// Preload the particle shaders so the async import triggered by the ParticleSystem constructor
// resolves from cache and does not race the test environment teardown.
import "core/Shaders/particles.vertex";
import "core/Shaders/particles.fragment";

describe("Particle emitter types clone", () => {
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

    it("keeps the mesh of a MeshParticleEmitter", () => {
        const mesh = CreateBox("box", {}, scene);
        const emitter = new MeshParticleEmitter(mesh);
        emitter.direction1.set(1, 2, 3);
        emitter.useMeshNormalsForDirection = false;

        const clone = emitter.clone();

        expect(clone.mesh).toBe(mesh);
        expect(clone.direction1.asArray()).toEqual([1, 2, 3]);
        expect(clone.direction1).not.toBe(emitter.direction1);
        expect(clone.useMeshNormalsForDirection).toBe(false);
    });

    it("does not add a mesh to the scene when a MeshParticleEmitter uses an instance", () => {
        const instance = CreateBox("box", {}, scene).createInstance("instance");

        const clone = new MeshParticleEmitter(instance).clone();

        expect(clone.mesh).toBe(instance);
        expect(scene.meshes.length).toBe(2);
    });

    it("keeps the mesh when a particle system is converted to a GPU one", () => {
        const mesh = CreateBox("box", {}, scene);
        const system = new ParticleSystem("system", 10, scene);
        system.particleEmitterType = new MeshParticleEmitter(mesh);

        const gpu = GPUParticleSystem.fromParticleSystem(system, scene);

        expect((gpu.particleEmitterType as MeshParticleEmitter).mesh).toBe(mesh);
    });

    describe("CustomParticleEmitter", () => {
        const setX = (value: number) => (_index: number, _particle: Nullable<Particle>, out: Vector3) => {
            out.set(value, 0, 0);
        };

        const createEmitter = () => {
            const emitter = new CustomParticleEmitter();
            emitter.particlePositionGenerator = setX(1);
            emitter.particleDestinationGenerator = setX(2);
            emitter.particleDirectionGenerator = setX(3);
            return emitter;
        };

        const expectSameGenerators = (actual: CustomParticleEmitter, expected: CustomParticleEmitter) => {
            expect(actual).not.toBe(expected);
            expect(actual.particlePositionGenerator).toBe(expected.particlePositionGenerator);
            expect(actual.particleDestinationGenerator).toBe(expected.particleDestinationGenerator);
            expect(actual.particleDirectionGenerator).toBe(expected.particleDirectionGenerator);
        };

        it("keeps its generators", () => {
            const emitter = createEmitter();
            expectSameGenerators(emitter.clone(), emitter);
        });

        it("keeps its generators when the particle system is cloned", () => {
            const system = new ParticleSystem("system", 10, scene);
            // Avoid auto-starting the clone so the test does not trigger async shader compilation.
            system.preventAutoStart = true;
            const emitter = createEmitter();
            system.particleEmitterType = emitter;

            const clone = system.clone("clone", null);

            expectSameGenerators(clone.particleEmitterType as CustomParticleEmitter, emitter);
        });
    });
});
