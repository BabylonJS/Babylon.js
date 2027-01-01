import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { ParticleSystem } from "core/Particles/particleSystem";
import { BasicSpriteUpdateBlock } from "core/Particles/Node/Blocks/Update/basicSpriteUpdateBlock";
import { CreateParticleBlock } from "core/Particles/Node/Blocks/Emitters/createParticleBlock";
import { ParticleTextureSourceBlock } from "core/Particles/Node/Blocks/particleSourceTextureBlock";
import { SetupSpriteSheetBlock } from "core/Particles/Node/Blocks/Emitters/setupSpriteSheetBlock";
import { SystemBlock } from "core/Particles/Node/Blocks/systemBlock";
import { NodeParticleSystemSet } from "core/Particles/Node/nodeParticleSystemSet";
import { Scene } from "core/scene";

import "core/Shaders/particles.vertex";
import "core/Shaders/particles.fragment";

describe("Particle sprite cell animation", () => {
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

    function createSystem(start: number, end: number, speed: number, loop: boolean) {
        const system = new ParticleSystem("sprites", 200, scene, null, true);
        system.emitter = Vector3.Zero();
        system.startSpriteCellID = start;
        system.endSpriteCellID = end;
        system.spriteCellChangeSpeed = speed;
        system.spriteCellLoop = loop;
        system.minLifeTime = system.maxLifeTime = 1;
        system.updateSpeed = 1 / 16;
        return system;
    }

    /**
     * Emits particles once and returns, for each of them, the cell it shows on every step of its life.
     */
    function playCells(system: ParticleSystem, count = 1) {
        const cells = new Map<number, number[]>();
        system.manualEmitCount = count;
        system.start();
        do {
            system.animate(true);
            for (const particle of system.particles) {
                cells.set(particle.id, [...(cells.get(particle.id) ?? []), particle.cellIndex]);
            }
        } while (system.particles.length > 0);
        expect(cells.size).toBe(count);
        return Array.from(cells.values());
    }

    it("stops on the end cell when it does not loop", () => {
        const [cells] = playCells(createSystem(4, 7, 2, false));

        expect(cells).toEqual([4, 4, 5, 5, 6, 6, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7]);
    });

    it("stops on the end cell when the cells are played backwards", () => {
        const [cells] = playCells(createSystem(7, 4, 2, false));

        expect(cells[0]).toBe(7);
        expect(cells.slice(8)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
        expect(Math.max(...cells)).toBeLessThanOrEqual(7);
        expect(Math.min(...cells)).toBe(4);
    });

    it("stays on a single cell", () => {
        const [cells] = playCells(createSystem(5, 5, 2, false));

        expect(new Set(cells)).toEqual(new Set([5]));
    });

    it("stops on the end cell when the start cell is random", () => {
        const system = createSystem(0, 7, 2, false);
        system.spriteRandomStartCell = true;

        for (const cells of playCells(system, 100)) {
            expect(Math.max(...cells)).toBe(7);
            expect(cells[cells.length - 1]).toBe(7);
        }
    });

    it("does not round past the end cell just before the end of the animation", () => {
        const system = createSystem(64, 127, 1, false);
        system.updateSpeed = 0.1;
        const [cells] = playCells(system);

        // Ten steps of 0.1 add up to 0.9999999999999999
        expect(cells).toHaveLength(11);
        expect(cells[10]).toBe(127);
    });

    it("keeps cycling through all the cells when it loops", () => {
        const [cells] = playCells(createSystem(4, 7, 2, true));

        expect(cells).toEqual([4, 4, 5, 5, 6, 6, 7, 7, 4, 4, 5, 5, 6, 6, 7, 7]);
    });

    it("stops on the end cell in a node particle system", async () => {
        const createBlock = new CreateParticleBlock("Create");
        createBlock.lifeTime.value = 1;
        const sheetBlock = new SetupSpriteSheetBlock("Sheet");
        sheetBlock.spriteCellChangeSpeed = 2;
        const updateBlock = new BasicSpriteUpdateBlock("Update");
        const textureBlock = new ParticleTextureSourceBlock("Texture");
        const systemBlock = new SystemBlock("System");
        systemBlock.updateSpeed = 1 / 16;
        createBlock.particle.connectTo(sheetBlock.particle);
        sheetBlock.output.connectTo(updateBlock.particle);
        updateBlock.output.connectTo(systemBlock.particle);
        textureBlock.textureOutput.connectTo(systemBlock.texture);
        const nodeSet = new NodeParticleSystemSet("node");
        nodeSet.systemBlocks.push(systemBlock);
        const system = (await nodeSet.buildAsync(scene)).systems[0] as ParticleSystem;

        const [cells] = playCells(system);

        expect(Math.max(...cells)).toBe(8);
        expect(cells[cells.length - 1]).toBe(8);
    });
});
