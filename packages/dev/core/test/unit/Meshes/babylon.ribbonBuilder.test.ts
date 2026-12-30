import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateRibbon } from "core/Meshes/Builders/ribbonBuilder";
import { ExtrudeShape } from "core/Meshes/Builders/shapeBuilder";
import { CreateTube } from "core/Meshes/Builders/tubeBuilder";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("Ribbon based builders", () => {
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

    // The biggest difference between the positions and normals of two meshes
    function getMaximumDifference(mesh: Mesh, expected: Mesh): number {
        const differences: number[] = [];
        for (const kind of [VertexBuffer.PositionKind, VertexBuffer.NormalKind]) {
            const data = mesh.getVerticesData(kind)!;
            const expectedData = expected.getVerticesData(kind)!;
            expect(data.length).toBe(expectedData.length);
            data.forEach((value, index) => differences.push(Math.abs(value - expectedData[index])));
        }
        return Math.max(...differences);
    }

    // The rings of a torus: a ribbon that is closed both ways
    const ringRadius = 3;
    function createRings(radius: number): Vector3[][] {
        const rings: Vector3[][] = [];
        for (let i = 0; i < 12; i++) {
            const angle = (i / 12) * 2 * Math.PI;
            const ring: Vector3[] = [];
            for (let j = 0; j < 8; j++) {
                const ringAngle = (j / 8) * 2 * Math.PI;
                const distance = ringRadius + radius * Math.cos(ringAngle);
                ring.push(new Vector3(distance * Math.cos(angle), radius * Math.sin(ringAngle), distance * Math.sin(angle)));
            }
            rings.push(ring);
        }
        return rings;
    }

    const curve = [new Vector3(0, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 2, 0.5), new Vector3(0.3, 3, 1.5)];
    const otherCurve = [new Vector3(0, 0, 0), new Vector3(0, 1.4, 0), new Vector3(0, 2, 1), new Vector3(1, 3, 1.5)];

    describe("update with the instance option", () => {
        const sides = [Mesh.FRONTSIDE, Mesh.BACKSIDE, Mesh.DOUBLESIDE];

        it.each(sides)("gives the same ribbon as a new one, with sideOrientation %i", (sideOrientation) => {
            for (const closeArray of [false, true]) {
                for (const closePath of [false, true]) {
                    const options = { closeArray, closePath, sideOrientation, updatable: true };
                    const ribbon = CreateRibbon("ribbon", { pathArray: createRings(1), ...options }, scene);
                    CreateRibbon("ribbon", { pathArray: createRings(1.5), instance: ribbon });

                    const expected = CreateRibbon("expected", { pathArray: createRings(1.5), ...options }, scene);
                    expect(getMaximumDifference(ribbon, expected)).toBeLessThan(1e-5);
                }
            }
        });

        it.each(sides)("gives the same tube as a new one, with sideOrientation %i", (sideOrientation) => {
            for (const arc of [1, 0.7]) {
                const options = { arc, sideOrientation, radius: 0.5, tessellation: 6, cap: Mesh.CAP_ALL, updatable: true };
                const tube = CreateTube("tube", { path: curve, ...options }, scene);
                CreateTube("tube", { path: otherCurve, instance: tube });

                const expected = CreateTube("expected", { path: otherCurve, ...options }, scene);
                expect(getMaximumDifference(tube, expected)).toBeLessThan(1e-5);
            }
        });

        it.each([0, -0.5, 2])("closes the tube when the arc is changed to %d", (arc) => {
            const options = { path: curve, radius: 0.5, tessellation: 6, updatable: true };
            const tube = CreateTube("tube", { ...options, arc: 0.5 }, scene);
            CreateTube("tube", { path: curve, arc, instance: tube });

            const expected = CreateTube("expected", { ...options, arc: 1 }, scene);
            expect(getMaximumDifference(tube, expected)).toBeLessThan(1e-5);
        });

        it.each(sides)("gives the same extruded shape as a new one, with sideOrientation %i", (sideOrientation) => {
            const shape = [new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(0, 1, 0)];
            const options = { shape, sideOrientation, closeShape: true, closePath: true, updatable: true };
            const extruded = ExtrudeShape("extruded", { path: curve, ...options }, scene);
            ExtrudeShape("extruded", { shape, path: otherCurve, instance: extruded });

            const expected = ExtrudeShape("expected", { path: otherCurve, ...options }, scene);
            expect(getMaximumDifference(extruded, expected)).toBeLessThan(1e-5);
        });
    });

    it("smooths all the seams of a ribbon closed both ways", () => {
        const ribbon = CreateRibbon("torus", { pathArray: createRings(1), closeArray: true, closePath: true }, scene);
        const positions = ribbon.getVerticesData(VertexBuffer.PositionKind)!;
        const normals = ribbon.getVerticesData(VertexBuffer.NormalKind)!;

        for (let i = 0; i < positions.length; i += 3) {
            const position = Vector3.FromArray(positions, i);
            const center = new Vector3(position.x, 0, position.z).normalize().scale(ringRadius);
            const normal = Vector3.FromArray(normals, i);
            expect(Math.abs(Vector3.Dot(normal, position.subtract(center)))).toBeCloseTo(1, 2);
        }
    });

    it("has no invalid normals when the ends of a closed path face opposite directions", () => {
        const halfTube = CreateTube("tube", { path: curve, radius: 0.5, tessellation: 8, arc: 0.5, cap: Mesh.CAP_ALL }, scene);

        expect(halfTube.getVerticesData(VertexBuffer.NormalKind)!.every(Number.isFinite)).toBe(true);
    });
});
