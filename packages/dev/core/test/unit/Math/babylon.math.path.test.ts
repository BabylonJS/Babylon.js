import { afterEach, describe, expect, it, vi } from "vitest";
import { Arc2, BezierCurve, Orientation, Path2, Path3D } from "../../../src/Maths/math.path";
import { Vector2, Vector3 } from "../../../src/Maths/math.vector";
import { BezierCurveEase } from "../../../src/Animations/easing";

// The y value of the curve at x = t, found by bisection on the curve parameter
const reference = (t: number, x1: number, y1: number, x2: number, y2: number) => {
    const bezier = (s: number, p1: number, p2: number) => 3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 60; i++) {
        const mid = (low + high) / 2;
        if (bezier(mid, x1, x2) < t) {
            low = mid;
        } else {
            high = mid;
        }
    }
    return bezier((low + high) / 2, y1, y2);
};

describe("BezierCurve.Interpolate", () => {
    it("reaches 1 at the end of curves that end with a flat slope in x", () => {
        // x2 = 1: the CSS "ease-in" family, e.g. Material's accelerate curve (0.4, 0, 1, 1)
        expect(BezierCurve.Interpolate(1, 0.4, 0, 1, 1)).toBe(1);
        expect(BezierCurve.Interpolate(1, 0.42, 0, 1, 1)).toBe(1);
        expect(BezierCurve.Interpolate(1, 0, 0, 1, 1)).toBe(1);
        expect(BezierCurve.Interpolate(1, 0.04, 0, 1, 1)).toBe(1);
    });

    it("stays finite where the slope in x is 0 inside the curve", () => {
        expect(BezierCurve.Interpolate(0.5, 1, 0, 0, 1)).toBeCloseTo(0.5, 6);
    });

    it("keeps an exact root on a flat x slope instead of bisecting away from it", () => {
        // x(0.5) is exactly 0.5 for (1, 0, 0, 1) and the slope there is 0. Parameters within
        // about 3e-6 of 0.5 also evaluate to 0.5 in floating point, so bisection would drift.
        expect(BezierCurve.Interpolate(0.5, 1, 0, 0, 1)).toBe(0.5);
        expect(BezierCurve.Interpolate(0.5, 1, 0.2, 0, 0.9)).toBeCloseTo(0.5375, 12);
    });

    it("is accurate for a small nonzero x2 near the stationary center", () => {
        // With x2 = 2**-53 the polynomial evaluates to exactly 0.5 at s = 0.5 by
        // cancellation, but the true root (and the correct y value) is near 0.49999673.
        // A false-zero early exit from Newton returns 0.5 instead.
        const got = BezierCurve.Interpolate(0.5, 1, 0, 2 ** -53, 1);
        const ref = reference(0.5, 1, 0, 2 ** -53, 1);
        expect(Math.abs(got - ref)).toBeLessThan(1e-5);
    });

    it("is accurate near a nearly-flat asymmetric x slope (the 0.05-step grid misses this case)", () => {
        // x1=0.99999, x2=0.0000102: the x slope is about 1.5e-5 at the midpoint.
        // A residual-only convergence check exits with an error > 0.003; stopping on the
        // Newton step size inside a bracket drives the error below 1e-5.
        const got = BezierCurve.Interpolate(0.5, 0.99999, 0, 0.0000102, 1);
        const ref = reference(0.5, 0.99999, 0, 0.0000102, 1);
        expect(Math.abs(got - ref)).toBeLessThan(1e-4);
    });

    it("matches the curve for any x1 and x2 in [0, 1]", () => {
        let worst = 0;
        for (let a = 0; a <= 20; a++) {
            for (let b = 0; b <= 20; b++) {
                for (let i = 0; i <= 100; i++) {
                    const x1 = a / 20;
                    const x2 = b / 20;
                    const t = i / 100;
                    const value = BezierCurve.Interpolate(t, x1, 0.2, x2, 0.9);
                    const error = Number.isFinite(value) ? Math.abs(value - reference(t, x1, 0.2, x2, 0.9)) : Infinity;
                    worst = Math.max(worst, error);
                }
            }
        }
        expect(worst).toBeLessThan(1e-5);
    });
});

describe("BezierCurveEase", () => {
    it("ends on 1 for an ease-in curve", () => {
        const ease = new BezierCurveEase(0.4, 0, 1, 1);
        expect(ease.ease(1)).toBe(1);
        expect(ease.ease(0)).toBe(0);
    });
});

describe("Path3D interpolated frames", () => {
    it.each([0.5, 1])("uses the vertex frame at position %s", (position) => {
        const path = new Path3D([Vector3.Zero(), new Vector3(2, 0, 0), new Vector3(2, 2, 0)]);
        expect(Vector3.Distance(path.getTangentAt(position, true), path.getTangentAt(position))).toBeLessThan(1e-6);
        expect(Vector3.Distance(path.getNormalAt(position, true), path.getNormalAt(position))).toBeLessThan(1e-6);
        expect(Vector3.Distance(path.getBinormalAt(position, true), path.getBinormalAt(position))).toBeLessThan(1e-6);
        expect(Vector3.Distance(path.getTangentAt(position - 1e-8, true), path.getTangentAt(position, true))).toBeLessThan(1e-6);
    });

    it("keeps an orthonormal frame at a repeated endpoint", () => {
        const path = new Path3D([Vector3.Zero(), new Vector3(2, 0, 0), new Vector3(2, 0, 0)]);
        const tangent = path.getTangentAt(1, true);
        const normal = path.getNormalAt(1, true);
        const binormal = path.getBinormalAt(1, true);

        for (const axis of [tangent, normal, binormal]) {
            expect(axis.length()).toBeCloseTo(1, 6);
        }
        expect(Vector3.Dot(tangent, normal)).toBeCloseTo(0, 6);
        expect(Vector3.Dot(tangent, binormal)).toBeCloseTo(0, 6);
        expect(Vector3.Dot(normal, binormal)).toBeCloseTo(0, 6);
        expect(Vector3.Distance(tangent, path.getTangentAt(1 - 1e-8, true))).toBeLessThan(1e-6);
        expect(Vector3.Distance(normal, path.getNormalAt(1 - 1e-8, true))).toBeLessThan(1e-6);
        expect(Vector3.Distance(binormal, path.getBinormalAt(1 - 1e-8, true))).toBeLessThan(1e-6);
    });

    it.each([1 - 1e-8, 1])("follows a raw return leg at position %s", (position) => {
        const path = new Path3D([Vector3.Zero(), new Vector3(2, 0, 0), Vector3.Zero()], null, true);
        const tangent = path.getTangentAt(position, true);
        const normal = path.getNormalAt(position, true);
        const binormal = path.getBinormalAt(position, true);

        expect(Vector3.Distance(tangent, new Vector3(-1, 0, 0))).toBeLessThan(1e-6);
        expect(normal.length()).toBeCloseTo(1, 6);
        expect(binormal.length()).toBeCloseTo(1, 6);
        expect(Vector3.Distance(Vector3.Cross(tangent, normal), binormal)).toBeLessThan(1e-6);
    });

    it("refreshes a repeated endpoint's fallback when updating the curve", () => {
        const original = [Vector3.Zero(), new Vector3(2, 0, 0), new Vector3(2, 1, 0), new Vector3(2, 1, 0), new Vector3(2, 1, 0)];
        const path = new Path3D(original, null, false, true);
        expect(Vector3.Distance(path.getTangentAt(1, true), Vector3.Up())).toBeLessThan(1e-6);

        const changed = [Vector3.Zero(), new Vector3(2, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 0, 0)];
        path.update(changed, null, true);
        expect(Vector3.Distance(path.getTangentAt(1, true), Vector3.Right())).toBeLessThan(1e-6);
    });

    it("recovers a raw frame when the initial normal parallels the tangent", () => {
        const path = new Path3D([Vector3.Zero(), new Vector3(2, 0, 0), Vector3.Zero(), new Vector3(0, 0, 2)], null, true);
        const tangent = path.getTangentAt(1, true);
        const normal = path.getNormalAt(1, true);
        const binormal = path.getBinormalAt(1, true);

        expect(Vector3.Distance(tangent, Vector3.Forward())).toBeLessThan(1e-6);
        expect(normal.length()).toBeCloseTo(1, 6);
        expect(binormal.length()).toBeCloseTo(1, 6);
        expect(Vector3.Distance(Vector3.Cross(tangent, normal), binormal)).toBeLessThan(1e-6);
    });

    it("uses the identity frame for the endpoint of an empty path", () => {
        const path = new Path3D([]);
        expect(path.getPreviousPointIndexAt(1)).toBe(-1);
        expect(path.getPreviousPointIndexAt(1)).toBe(-1);
        expect(path.getTangentAt(1, true).asArray()).toEqual(Vector3.Forward().asArray());
        expect(path.getNormalAt(1, true).asArray()).toEqual(Vector3.Right().asArray());
        expect(path.getBinormalAt(1, true).asArray()).toEqual(Vector3.Up().asArray());
    });

    it("keeps a cached endpoint's frame after its point object is replaced", () => {
        const path = new Path3D([Vector3.Zero(), new Vector3(2, 0, 0)]);
        const endpoint = path.getPointAt(1);
        path.getPoints()[1] = endpoint.clone();
        expect(Vector3.Distance(path.getTangentAt(1, true), path.getTangentAt(1))).toBeLessThan(1e-6);
    });
});

describe("Path3D.slice", () => {
    it.each([
        { end: 0.5, x: [0, 2] },
        { end: 0.75, x: [0, 2, 3] },
        { end: 1, x: [0, 2, 4] },
    ])("keeps a single endpoint at $end", ({ end, x }) => {
        const path = new Path3D([new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(4, 0, 0)]);
        const sliced = path.slice(0, end);
        expect(sliced.getPoints().map((point) => point.x)).toEqual(x);
        expect(sliced.getTangentAt(1).asArray()).toEqual([1, 0, 0]);
    });

    it("keeps one endpoint when interpolation rounds back to the previous vertex", () => {
        const path = new Path3D([new Vector3(0, 0, 0), new Vector3(7, 0, 0), new Vector3(100, 0, 0)]);
        const sliced = path.slice(0, 0.07);
        expect(sliced.getPoints().map((point) => point.x)).toEqual([0, 7]);
        expect(sliced.getTangentAt(1).asArray()).toEqual([1, 0, 0]);
    });

    it("keeps a two-point path when the slice starts and ends at the same vertex", () => {
        const path = new Path3D([new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(4, 0, 0)]);
        expect(
            path
                .slice(0.5, 0.5)
                .getPoints()
                .map((point) => point.x)
        ).toEqual([2, 2]);
    });
});

describe("Path2 curves", () => {
    const hasRepeatedPoint = (path: Path2) => {
        const points = path.getPoints();
        return points.some((point, i) => i > 0 && point.equals(points[i - 1]));
    };

    it("does not repeat the start point of a quadratic curve", () => {
        const path = new Path2(0, 0).addLineTo(2, 0).addQuadraticCurveTo(3, 1, 2, 2, 4);
        const points = path.getPoints();
        expect(points.length).toBe(6);
        expect(hasRepeatedPoint(path)).toBe(false);
        expect(points[5].x).toBeCloseTo(2, 10);
        expect(points[5].y).toBeCloseTo(2, 10);
    });

    it("does not repeat the start point of a bezier curve", () => {
        const path = new Path2(0, 0).addBezierCurveTo(0, 1, 1, 1, 1, 0, 2);
        const points = path.getPoints();
        expect(points.length).toBe(3);
        expect(hasRepeatedPoint(path)).toBe(false);
        expect(points[2].x).toBeCloseTo(1, 10);
        expect(points[2].y).toBeCloseTo(0, 10);
    });
});

describe("Path2.isPointInside", () => {
    // A ray from the point passes exactly through a vertex
    it("counts a vertex on the ray once", () => {
        const diamond = new Path2(0, -1).addLineTo(1, 0).addLineTo(0, 1).addLineTo(-1, 0).close();
        expect(diamond.isPointInside(new Vector2(0, 0))).toBe(true);
        expect(diamond.isPointInside(new Vector2(0.5, 0))).toBe(true);
        expect(diamond.isPointInside(new Vector2(-0.5, 0))).toBe(true);
        expect(diamond.isPointInside(new Vector2(2, 0))).toBe(false);
        expect(diamond.isPointInside(new Vector2(-2, 0))).toBe(false);
    });

    it("ignores a ray that only touches a peak or a valley", () => {
        // Zigzag top edge with peaks at y = 4 and notches down to y = 2
        const zigzag = new Path2(0, 0).addLineTo(4, 0).addLineTo(4, 4).addLineTo(3, 2).addLineTo(2, 4).addLineTo(1, 2).addLineTo(0, 4).close();
        expect(zigzag.isPointInside(new Vector2(0.5, 2))).toBe(true);
        expect(zigzag.isPointInside(new Vector2(2.5, 2))).toBe(true);
        expect(zigzag.isPointInside(new Vector2(-1, 2))).toBe(false);
        expect(zigzag.isPointInside(new Vector2(5, 2))).toBe(false);
        expect(zigzag.isPointInside(new Vector2(1, 3))).toBe(false);
        // Ray from (1,4) goes left and touches the peak at (0,4): it must not toggle parity
        expect(zigzag.isPointInside(new Vector2(1, 4))).toBe(false);
        expect(zigzag.isPointInside(new Vector2(2, 4))).toBe(true);
    });

    it("does not misclassify a point outside a triangle with a near-horizontal edge", () => {
        // Edge (2,0)->(0,EPSILON/2) has |edgeDy| <= Number.EPSILON.
        // A naive half-open rule applied only to edges with |edgeDy| > EPSILON would skip
        // the edge ending at (2,0) but let the vertical closing edge toggle once, giving the
        // wrong answer. Applying the half-open rule to all non-horizontal edges fixes this.
        const tri = new Path2(0, -1)
            .addLineTo(2, 0)
            .addLineTo(0, Number.EPSILON / 2)
            .close();
        expect(tri.isPointInside(new Vector2(3, 0))).toBe(false);
        expect(tri.isPointInside(new Vector2(1, -0.5))).toBe(true);
        expect(tri.isPointInside(new Vector2(-1, 0))).toBe(false);
    });

    it("does not report a boundary hit when the edge determinant underflows", () => {
        // Left edge (0,0)->(0.25, 2*MIN_VALUE) crosses y = MIN_VALUE at x = 0.125.
        // Both determinant products underflow to 0 for a point at x = 0.0625.
        const quad = new Path2(0, 0)
            .addLineTo(0.25, 2 * Number.MIN_VALUE)
            .addLineTo(1, 1)
            .addLineTo(1, 0)
            .close();
        expect(quad.isPointInside(new Vector2(0.0625, Number.MIN_VALUE))).toBe(false);
        expect(quad.isPointInside(new Vector2(0.5, Number.MIN_VALUE))).toBe(true);
        expect(quad.isPointInside(new Vector2(0.125, Number.MIN_VALUE))).toBe(true);
    });

    it("detects a point on a subnormal-height edge as a boundary hit", () => {
        // Quadrilateral (-1,0),(0,0),(8,4),(-1,4).
        // The right edge (0,0)->(8,4) crosses y=MIN_VALUE at x=2*MIN_VALUE.
        // With the divide-first crossX formula, (MIN_VALUE/4)*8 underflows to 0,
        // causing an incorrect interior toggle and a false negative for the boundary point.
        const m = Number.MIN_VALUE;
        const quad = new Path2(-1, 0).addLineTo(0, 0).addLineTo(8, 4).addLineTo(-1, 4).close();
        expect(quad.isPointInside(new Vector2(2 * m, m))).toBe(true); // exactly on right edge
        expect(quad.isPointInside(new Vector2(m, m))).toBe(true); // just left of right edge, interior
        expect(quad.isPointInside(new Vector2(3 * m, m))).toBe(false); // just right of right edge, outside
    });

    it("does not report a boundary hit when both determinant products underflow to zero", () => {
        // The left edge (0,0)->(t,t) crosses y = t/2 at x = t/2, so (t/4, t/2) is outside.
        // Both products are about t^2 and round to 0, even after scaling by 2^52.
        const t = 2 ** -600;
        const quad = new Path2(0, 0).addLineTo(t, t).addLineTo(1, t).addLineTo(1, 0).close();
        expect(quad.isPointInside(new Vector2(t / 4, t / 2))).toBe(false);
        expect(quad.isPointInside(new Vector2(t / 2, t / 2))).toBe(true); // on the left edge
        expect(quad.isPointInside(new Vector2((3 * t) / 4, t / 2))).toBe(true);
    });

    it("detects a point on a very tall vertical edge as a boundary hit", () => {
        // Scaling the query height here overflows to Infinity, so the vertical edge is compared on x alone
        const h = 2 ** 1000;
        const rect = new Path2(-1, 0).addLineTo(0, 0).addLineTo(0, h).addLineTo(-1, h).close();
        expect(rect.isPointInside(new Vector2(0, h / 2))).toBe(true);
        expect(rect.isPointInside(new Vector2(-0.5, h / 2))).toBe(true);
        expect(rect.isPointInside(new Vector2(0.5, h / 2))).toBe(false);
    });

    it("compares products exactly when both overflow", () => {
        // Left edge (0,0)->(w,h): both products are near 2^1099 and overflow to Infinity
        const w = 2 ** 100;
        const h = 2 ** 1000;
        const tri = new Path2(0, 0)
            .addLineTo(w, h)
            .addLineTo(2 * w, 0)
            .close();
        expect(tri.isPointInside(new Vector2(w / 2, h / 2))).toBe(true); // on the left edge
        expect(tri.isPointInside(new Vector2(w / 4, h / 2))).toBe(false);
        expect(tri.isPointInside(new Vector2(w, h / 2))).toBe(true);
    });

    it("detects a point exactly on an edge whose x span rounds", () => {
        // (2 - 2u, 1) is exactly on the left edge (1 - 3u, 0)->(4, 3), but 4 - (1 - 3u) rounds to 3 + 4u
        const u = Number.EPSILON;
        const quad = new Path2(1 - 3 * u, 0).addLineTo(4, 3).addLineTo(5, 3).addLineTo(5, 0).close();
        expect(quad.isPointInside(new Vector2(2 - 2 * u, 1))).toBe(true);
        expect(quad.isPointInside(new Vector2(2 - 4 * u, 1))).toBe(false);
        expect(quad.isPointInside(new Vector2(2, 1))).toBe(true);
    });

    it("resolves a near-edge query that falls below the floating-point error bound", () => {
        // Triangle (0,0),(2,2),(2,0); (1+eps, 1) is just inside the left edge.
        // The floating-point error bound is ~6*eps, which exceeds the determinant 2*eps,
        // so the exact integer path is required.
        const tri = new Path2(0, 0).addLineTo(2, 2).addLineTo(2, 0).close();
        expect(tri.isPointInside(new Vector2(1 + Number.EPSILON, 1))).toBe(true);
        expect(tri.isPointInside(new Vector2(1 - Number.EPSILON, 1))).toBe(false);
    });
    it("detects a point on a wide edge whose error terms would overflow", () => {
        // (w/2, 1) is the midpoint of the edge (0,0)->(w,2); splitting w into halves for an error-free product overflows
        const w = 2 ** 1000;
        const tri = new Path2(0, 0).addLineTo(w, 2).addLineTo(w, 0).close();
        expect(tri.isPointInside(new Vector2(w / 2, 1))).toBe(true);
        expect(tri.isPointInside(new Vector2(w / 2 - 2 ** 948, 1))).toBe(false);
        expect(tri.isPointInside(new Vector2(w / 2 + 2 ** 948, 1))).toBe(true);
    });

    describe("without BigInt", () => {
        afterEach(() => {
            vi.unstubAllGlobals();
            vi.resetModules();
        });

        it("gives the same results when the runtime has no BigInt", async () => {
            vi.stubGlobal("BigInt", undefined);
            vi.resetModules();
            const { Path2: IsolatedPath2 } = await import("../../../src/Maths/math.path");
            const { Vector2: IsolatedVector2 } = await import("../../../src/Maths/math.vector");
            expect(typeof BigInt).toBe("undefined");

            const u = Number.EPSILON;
            const quad = new IsolatedPath2(1 - 3 * u, 0).addLineTo(4, 3).addLineTo(5, 3).addLineTo(5, 0).close();
            expect(quad.isPointInside(new IsolatedVector2(2 - 2 * u, 1))).toBe(true);
            expect(quad.isPointInside(new IsolatedVector2(2 - 4 * u, 1))).toBe(false);
            expect(quad.isPointInside(new IsolatedVector2(2, 1))).toBe(true);

            const tri = new IsolatedPath2(0, 0).addLineTo(2, 2).addLineTo(2, 0).close();
            expect(tri.isPointInside(new IsolatedVector2(1 + u, 1))).toBe(true);
            expect(tri.isPointInside(new IsolatedVector2(1 - u, 1))).toBe(false);

            const t = 2 ** -600;
            const small = new IsolatedPath2(0, 0).addLineTo(t, t).addLineTo(1, t).addLineTo(1, 0).close();
            expect(small.isPointInside(new IsolatedVector2(t / 4, t / 2))).toBe(false);
            expect(small.isPointInside(new IsolatedVector2(t / 2, t / 2))).toBe(true);

            const w = 2 ** 1000;
            const wide = new IsolatedPath2(0, 0).addLineTo(w, 2).addLineTo(w, 0).close();
            expect(wide.isPointInside(new IsolatedVector2(w / 2, 1))).toBe(true);
        });
    });
});

describe("Arc2", () => {
    // Point on the unit circle at the given angle in degrees
    const onCircle = (degrees: number) => new Vector2(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180));

    it("goes through the mid point when the arc is longer than half a turn", () => {
        const cases: [number, number, number, Orientation, number][] = [
            [0, 90, 180, Orientation.CCW, 180],
            [0, 100, 270, Orientation.CCW, 270],
            [0, 200, 270, Orientation.CCW, 270],
            [0, 190, 350, Orientation.CCW, 350],
            [0, -100, -270, Orientation.CW, 270],
            [0, -200, -270, Orientation.CW, 270],
            [30, 250, 10, Orientation.CCW, 340],
        ];
        for (const [start, mid, end, orientation, sweep] of cases) {
            const arc = new Arc2(onCircle(start), onCircle(mid), onCircle(end));
            expect(arc.orientation).toBe(orientation);
            expect(arc.angle.degrees()).toBeCloseTo(sweep, 8);
            expect(arc.radius).toBeCloseTo(1, 10);
        }
    });

    it("samples a long arc through its mid point in Path2.addArcTo", () => {
        const start = onCircle(0);
        const mid = onCircle(200);
        const end = onCircle(270);
        const points = new Path2(start.x, start.y).addArcTo(mid.x, mid.y, end.x, end.y, 27).getPoints();
        // 27 segments of 10 degrees: the 20th point is the mid point, the last one the end point
        expect(points.length).toBe(28);
        expect(points[20].x).toBeCloseTo(mid.x, 10);
        expect(points[20].y).toBeCloseTo(mid.y, 10);
        expect(points[27].x).toBeCloseTo(end.x, 10);
        expect(points[27].y).toBeCloseTo(end.y, 10);
    });

    it("samples a nearly-straight arc (subnormal sweep) without collapsing to a point", () => {
        // Three nearly collinear points going straight up. The circumradius is huge and the sweep
        // angle is tiny (< 1e-14 degrees). The double-modulo form ((sweep + 360) % 360) rounds
        // 360 + epsilon to 360 in float64 and then takes 360 % 360 = 0, collapsing the arc.
        const e = 2 ** -60;
        const points = new Path2(0, 0).addArcTo(-e, 1, -3 * e, 2, 2).getPoints();
        expect(points[1].y).toBeGreaterThan(0.5);
        // The last sample is the end point, not just somewhere past the middle
        expect(points[2].x).toBeCloseTo(-3 * e, 10);
        expect(points[2].y).toBeCloseTo(2, 10);
    });

    it("keeps a tiny sweep that the degree conversion would round away", () => {
        // The end angles differ by 4.4e-16 radians, but both round to the same value in degrees
        const arc = new Arc2(new Vector2(0, 0), new Vector2(-0.23123270897015352, 0.9728984707061289), new Vector2(-0.4624654179403068, 1.9457969414122578));
        expect(arc.angle.radians()).toBeGreaterThan(0);
        expect(arc.angle.radians()).toBeLessThan(1e-14);
    });
});
