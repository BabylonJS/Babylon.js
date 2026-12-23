import { HighestCommonFactor } from "../../../src/Maths/math.scalar.functions";

describe("HighestCommonFactor", () => {
    it("returns the highest common factor of two integers", () => {
        expect(HighestCommonFactor(12, 8)).toBe(4);
        expect(HighestCommonFactor(8, 12)).toBe(4);
        expect(HighestCommonFactor(7, 3)).toBe(1);
        expect(HighestCommonFactor(6, 6)).toBe(6);
    });

    it("returns the other number when one of them is 0", () => {
        expect(HighestCommonFactor(0, 5)).toBe(5);
        expect(HighestCommonFactor(5, 0)).toBe(5);
        expect(HighestCommonFactor(0, 0)).toBe(0);
    });

    it("never returns a negative factor", () => {
        expect(HighestCommonFactor(4, -6)).toBe(2);
        expect(HighestCommonFactor(-4, 6)).toBe(2);
        expect(HighestCommonFactor(-4, -6)).toBe(2);
        expect(HighestCommonFactor(-5, 0)).toBe(5);
    });

    it("returns NaN for inputs that are not finite", () => {
        expect(HighestCommonFactor(NaN, 5)).toBeNaN();
        expect(HighestCommonFactor(5, Infinity)).toBeNaN();
        expect(HighestCommonFactor(-Infinity, 5)).toBeNaN();
    });
});
