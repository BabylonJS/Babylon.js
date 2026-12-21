import { describe, it, expect } from "vitest";
import { Spherical } from "core/Maths/math.polar";
import { Vector3 } from "core/Maths/math.vector";

describe("Babylon Math Polar", () => {
    describe("Spherical.FromVector3ToRef", () => {
        it("should preserve horizontal components near the north pole", () => {
            const input = new Vector3(1e-9, 1, 2e-9);
            const spherical = Spherical.FromVector3(input);
            const roundTrip = spherical.toVector3();

            expect(spherical.theta).toBeGreaterThan(0);
            expect(spherical.theta).toBeCloseTo(Math.hypot(input.x, input.z), 15);
            expect(roundTrip.x).toBeCloseTo(input.x, 15);
            expect(roundTrip.y).toBeCloseTo(input.y, 15);
            expect(roundTrip.z).toBeCloseTo(input.z, 15);
        });

        it("should preserve horizontal components near the south pole", () => {
            const input = new Vector3(3e-7, -1, -4e-7);
            const spherical = Spherical.FromVector3(input);
            const roundTrip = spherical.toVector3();

            expect(spherical.theta).toBeLessThan(Math.PI);
            expect(Math.PI - spherical.theta).toBeCloseTo(5e-7, 13);
            expect(roundTrip.x).toBeCloseTo(input.x, 13);
            expect(roundTrip.y).toBeCloseTo(input.y, 13);
            expect(roundTrip.z).toBeCloseTo(input.z, 13);
        });

        it("should canonicalize positive and signed-zero vectors to positive-zero spherical coordinates", () => {
            const zeroVariants = [Vector3.Zero(), Vector3.Zero().scaleInPlace(-1), new Vector3(-0, 0, -0)];
            for (const zero of zeroVariants) {
                const ref = new Spherical(5, 1, 2);
                Spherical.FromVector3ToRef(zero, ref);

                expect(Object.is(ref.radius, 0)).toBe(true);
                expect(Object.is(ref.theta, 0)).toBe(true);
                expect(Object.is(ref.phi, 0)).toBe(true);
                const roundTrip = ref.toVector3();
                expect(roundTrip.x).toBe(0);
                expect(roundTrip.y).toBe(0);
                expect(roundTrip.z).toBe(0);
            }
        });

        it("should preserve spherical angles for nonzero vectors whose length underflows to zero", () => {
            const tinySouth = new Vector3(0, -1e-200, 0);
            expect(tinySouth.length()).toBe(0);
            const south = Spherical.FromVector3(tinySouth);
            expect(south.theta).toBeCloseTo(Math.PI, 15);

            const tinyDiag = new Vector3(1e-200, 0, 1e-200);
            expect(tinyDiag.length()).toBe(0);
            const diag = Spherical.FromVector3(tinyDiag);
            expect(diag.theta).toBeCloseTo(Math.PI / 2, 15);
            expect(diag.phi).toBeCloseTo(Math.PI / 4, 15);
        });

        it("should match exact poles and general directions", () => {
            const north = Spherical.FromVector3(new Vector3(0, 2, 0));
            expect(north.radius).toBe(2);
            expect(north.theta).toBe(0);

            const south = Spherical.FromVector3(new Vector3(0, -2, 0));
            expect(south.radius).toBe(2);
            expect(south.theta).toBeCloseTo(Math.PI, 15);

            const general = new Vector3(1, 2, 3);
            const roundTrip = Spherical.FromVector3(general).toVector3();
            expect(roundTrip.x).toBeCloseTo(general.x, 12);
            expect(roundTrip.y).toBeCloseTo(general.y, 12);
            expect(roundTrip.z).toBeCloseTo(general.z, 12);
        });
    });
});
