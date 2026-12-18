import { describe, expect, it } from "vitest";
import { Curve3, Path3D } from "../../../src/Maths/math.path";
import { Vector3 } from "../../../src/Maths/math.vector";

describe("Curve3.ArcThru3Points", () => {
    const first = new Vector3(1, 0, 0);
    const second = new Vector3(0, 1, 0);
    const third = new Vector3(-1, 0, 0);

    it("makes a full circle of steps segments that ends on its first point", () => {
        for (let steps = 3; steps <= 64; steps++) {
            const points = Curve3.ArcThru3Points(first, second, third, steps, false, true).getPoints();

            expect(points.length).toBe(steps + 1);
            // Both endpoints are exact clones of first, not trig reconstructions.
            expect(points[0].equals(first)).toBe(true);
            expect(points[points.length - 1].equals(first)).toBe(true);
            // every segment has the same length, including the one that closes the circle
            const segment = 2 * Math.sin(Math.PI / steps);
            for (let i = 1; i < points.length; i++) {
                expect(Vector3.Distance(points[i - 1], points[i])).toBeCloseTo(segment, 10);
            }
        }
    });

    it("returns a one-point arc for zero steps without throwing", () => {
        const points = Curve3.ArcThru3Points(first, second, third, 0, false, true).getPoints();
        expect(points.length).toBe(1);
        expect(points[0].equals(first)).toBe(true);
    });

    it("keeps a closing sample and a tangent frame for positive step counts below one", () => {
        for (const steps of [0.5, 0.999]) {
            const points = Curve3.ArcThru3Points(first, second, third, steps, false, true).getPoints();
            expect(points.length).toBe(2);
            expect(points[0].equals(first)).toBe(true);
            expect(points[1].equals(first)).toBe(true);
            expect(points[0]).not.toBe(points[1]);

            const path = new Path3D(points);
            expect(path.getTangents().length).toBe(2);
            expect(path.getTangents()[0]).toBeDefined();
            expect(path.getNormals()[0]).toBeDefined();
        }
    });

    it("does not cut short an arc that ends next to where it starts", () => {
        // Points at 0, 180 and 359 degrees: the arc is 359 degrees long, but its end is close enough to its
        // start that the end test stopped at the very first sample and returned only first and third.
        const onCircle = (degrees: number) => new Vector3(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0);
        for (const [end, steps] of [
            [359, 32],
            [359.9, 32],
            [350, 4],
        ]) {
            const points = Curve3.ArcThru3Points(onCircle(0), onCircle(180), onCircle(end), steps).getPoints();
            const sweep = (end * Math.PI) / 180;

            // One sample every 1 / steps radians up to the end point, so no segment is much longer than one step
            // (the last one, to the end point, can be up to the end test's tolerance)
            expect(points.length).toBeGreaterThan(sweep * steps - 1);
            for (let i = 1; i < points.length; i++) {
                expect(Vector3.Distance(points[i - 1], points[i])).toBeLessThan(1.6 / steps);
            }
            expect(points[points.length - 1].equals(onCircle(end))).toBe(true);
            for (const point of points) {
                expect(point.length()).toBeCloseTo(1, 10);
            }
            // The arc goes through the middle point
            const nearest = Math.min(...points.map((point) => Vector3.Distance(point, onCircle(180))));
            expect(nearest).toBeLessThan(1 / steps);
        }
    });

    it("returns two endpoints for zero steps or a step that spans the whole arc", () => {
        const onCircle270 = (degrees: number) => new Vector3(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0);
        // steps=0: dStep=Infinity, no interior sample possible
        const pts0 = Curve3.ArcThru3Points(onCircle270(0), onCircle270(90), onCircle270(270), 0).getPoints();
        expect(pts0.length).toBe(2);
        expect(pts0[0].equalsWithEpsilon(onCircle270(0), 1e-12)).toBe(true);
        expect(pts0[1].equals(onCircle270(270))).toBe(true);
        // steps=0.2: dStep=5 > sweep(270-deg)~4.71, no interior sample possible
        const pts02 = Curve3.ArcThru3Points(onCircle270(0), onCircle270(90), onCircle270(270), 0.2).getPoints();
        expect(pts02.length).toBe(2);
        expect(pts02[0].equalsWithEpsilon(onCircle270(0), 1e-12)).toBe(true);
        expect(pts02[1].equals(onCircle270(270))).toBe(true);
    });

    it("keeps the samples of an ordinary arc", () => {
        const points = Curve3.ArcThru3Points(first, second, third, 32).getPoints();
        // Half a turn: samples at 0, 1/32, ..., 100/32 radians, then the end point
        expect(points.length).toBe(102);
        expect(points[0].equalsWithEpsilon(first, 1e-12)).toBe(true);
        expect(points[101].equals(third)).toBe(true);
    });

    it("returns only endpoints when a coarse step spans the short arc", () => {
        // 90-degree arc with steps=1: dStep=1 rad < sweep≈1.571, but the start
        // already passes the per-component endpoint test, so no interior points should be emitted.
        const a = new Vector3(5, 0, 0);
        const b = new Vector3(3, 4, 0);
        const c = new Vector3(0, 5, 0);
        const pts = Curve3.ArcThru3Points(a, b, c, 1).getPoints();
        expect(pts.length).toBe(2);
        expect(pts[0].equalsWithEpsilon(a, 1e-12)).toBe(true);
        expect(pts[1].equals(c)).toBe(true);
    });
    it("keeps the interior sample when the start does not pass the end test", () => {
        // 120-degree unit arc with steps=1: the start is too far from the end, so the sample at 1 rad stays
        const a = new Vector3(1, 0, 0);
        const b = new Vector3(0, 1, 0);
        const c = new Vector3(-0.5, Math.sqrt(3) / 2, 0);
        const curve = Curve3.ArcThru3Points(a, b, c, 1);
        const pts = curve.getPoints();
        expect(pts.length).toBe(3);
        expect(pts[1].equalsWithEpsilon(new Vector3(Math.cos(1), Math.sin(1), 0), 1e-12)).toBe(true);
        expect(pts[2].equals(c)).toBe(true);
        expect(curve.length()).toBeCloseTo(Vector3.Distance(a, pts[1]) + Vector3.Distance(pts[1], c), 12);
    });
});
