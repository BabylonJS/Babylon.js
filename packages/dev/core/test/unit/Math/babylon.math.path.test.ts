import { describe, expect, it } from "vitest";
import { BezierCurve, Path2, Path3D } from "../../../src/Maths/math.path";
import { Vector3 } from "../../../src/Maths/math.vector";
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
