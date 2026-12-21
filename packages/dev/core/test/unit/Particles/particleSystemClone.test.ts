import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector2, Vector3 } from "core/Maths/math.vector";
import { ParticleSystem } from "core/Particles/particleSystem";
import { SubEmitter } from "core/Particles/subEmitter";
import { Texture } from "core/Materials/Textures/texture";
import { Scene } from "core/scene";

// A sub emitter creates the mesh it emits from, by class name.
import "core/Meshes/abstractMesh";
import "core/Meshes/mesh";

// Preload the particle shaders so the async import triggered by the ParticleSystem constructor
// resolves from cache and does not race the test environment teardown.
import "core/Shaders/particles.vertex";
import "core/Shaders/particles.fragment";

describe("ParticleSystem.clone", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("preserves the source particle texture and its settings when cloneTexture is false", () => {
        const system = new ParticleSystem("source", 100, scene);
        system.emitter = new Vector3(0, 0, 0);
        // Avoid auto-starting the clone so the test does not trigger async shader compilation.
        system.preventAutoStart = true;

        // A texture whose display name differs from its actual source, with non-default settings.
        // Reloading the texture by name (the old clone behavior) would load a different image and
        // reset these settings to their defaults.
        const texture = new Texture("https://example.com/actual-source.png", scene);
        texture.name = "https://example.com/display-name.png";
        texture.level = 2;
        texture.coordinatesIndex = 1;
        system.particleTexture = texture;

        const clone = system.clone("clone", undefined);

        expect(clone.particleTexture).toBeTruthy();
        // The clone must be an independent copy, not the same instance.
        expect(clone.particleTexture).not.toBe(texture);
        // Texture settings must survive the clone (previously reset by the name-based reload).
        expect(clone.particleTexture!.level).toBe(2);
        expect((clone.particleTexture as Texture).coordinatesIndex).toBe(1);

        // Disposing the source (as in the forum repro) must not break the clone's texture.
        system.dispose();
        expect(clone.particleTexture).toBeTruthy();
        expect(clone.particleTexture!.level).toBe(2);

        clone.dispose();
    });

    it("falls back to reloading the texture by name when the source texture cannot be cloned", () => {
        const system = new ParticleSystem("source", 100, scene);
        system.emitter = new Vector3(0, 0, 0);
        system.preventAutoStart = true;

        const texture = new Texture("https://example.com/flare.png", scene);
        // BaseTexture.clone() can legally return null; the clone must not silently drop the texture.
        vi.spyOn(texture, "clone").mockReturnValue(null as unknown as Texture);
        system.particleTexture = texture;

        const clone = system.clone("clone", undefined);

        // Since the texture could not be cloned, it is reloaded from its name instead of being lost.
        expect(clone.particleTexture).toBeTruthy();
        expect(clone.particleTexture!.name).toBe("https://example.com/flare.png");

        clone.dispose();
    });

    describe("layer mask, fog, depth write and pivot", () => {
        const createSystem = () => {
            const system = new ParticleSystem("source", 100, scene);
            system.emitter = new Vector3(0, 0, 0);
            system.preventAutoStart = true;
            system.layerMask = 0x10000000;
            system.applyFog = true;
            system.forceDepthWrite = true;
            system.translationPivot = new Vector2(0.5, -0.25);
            return system;
        };

        const expectSameSettings = (system: ParticleSystem) => {
            expect(system.layerMask).toBe(0x10000000);
            expect(system.applyFog).toBe(true);
            expect(system.forceDepthWrite).toBe(true);
            expect(system.translationPivot.asArray()).toEqual([0.5, -0.25]);
        };

        it("are kept by clone", () => {
            const system = createSystem();
            const clone = system.clone("clone", undefined);

            expectSameSettings(clone);
            expect(clone.translationPivot).not.toBe(system.translationPivot);
        });

        it("are kept by a serialize and Parse round trip", () => {
            const data = JSON.parse(JSON.stringify(createSystem().serialize()));

            expectSameSettings(ParticleSystem.Parse(data, scene, ""));
        });

        it("are kept when a sub emitter is cloned", () => {
            expectSameSettings(new SubEmitter(createSystem()).clone().particleSystem);
        });

        it("get their defaults from data saved without them", () => {
            const data = JSON.parse(JSON.stringify(createSystem().serialize()));
            delete data.layerMask;
            delete data.applyFog;
            delete data.forceDepthWrite;
            delete data.translationPivot;
            scene.defaultRenderableLayerMask = 0x20000000;

            const system = ParticleSystem.Parse(data, scene, "");

            expect(system.layerMask).toBe(0x20000000);
            expect(system.applyFog).toBe(false);
            expect(system.forceDepthWrite).toBe(false);
            expect(system.translationPivot.asArray()).toEqual([0, 0]);
        });
    });
});
