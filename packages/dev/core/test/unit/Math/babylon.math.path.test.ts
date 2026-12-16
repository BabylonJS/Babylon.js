import { describe, expect, it } from "vitest";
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
