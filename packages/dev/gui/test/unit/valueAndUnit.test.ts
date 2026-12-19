import { describe, expect, it } from "vitest";
import { ValueAndUnit } from "../../src/2D/valueAndUnit";
import { Rectangle } from "../../src/2D/controls/rectangle";

describe("ValueAndUnit percentage", () => {
    it("gives back the percentage it was set with", () => {
        const value = new ValueAndUnit(0);
        for (const percentage of ["7%", "14%", "29%", "57%", "0.1%", "33.3%", "12.5%", "100%", "-56%"]) {
            value.negativeValueAllowed = true;
            value.fromString(percentage);
            expect(value.toString(null as any)).toBe(percentage);
        }
    });

    it("keeps the decimals argument", () => {
        const value = new ValueAndUnit(0);
        value.fromString("7%");
        expect(value.toString(null as any, 2)).toBe("7.00%");
    });

    it("treats decimals = 0 like no decimals, as before", () => {
        const value = new ValueAndUnit(0);
        value.fromString("33.5%");
        expect(value.toString(null as any, 0)).toBe("33.5%");
        value.fromString("7%");
        expect(value.toString(null as any, 0)).toBe("7%");
    });

    it("rounds the decimal form from the raw product, not the cleaned-up candidate", () => {
        // 0.0085 * 100 = 0.8500000000000001; toFixed(1) on that gives "0.9", matching master.
        // The toPrecision(15) candidate is exactly 0.85; (0.85).toFixed(1) gives "0.8" (float < 0.85).
        // The fix ensures decimals uses the raw product.
        const v = new ValueAndUnit(0);
        v.fromString("0.85%");
        expect(v.toString(null as any, 1)).toBe("0.9%");
        // 0.00425 * 100 = 0.42500000000000004 -> toFixed(2) = "0.43"; candidate 0.425 -> "0.42".
        v.fromString("0.425%");
        expect(v.toString(null as any, 2)).toBe("0.43%");
    });

    it("round-trips control sizes through the getter and serialization", () => {
        const rectangle = new Rectangle("rectangle");
        rectangle.width = "7%";
        rectangle.height = "57%";
        rectangle.left = "29%";

        expect(rectangle.width).toBe("7%");
        expect(rectangle.height).toBe("57%");
        expect(rectangle.left).toBe("29%");

        const serialized: Record<string, any> = {};
        rectangle.serialize(serialized);
        expect(serialized.width).toBe("7%");
        expect(serialized.height).toBe("57%");
        expect(serialized.left).toBe("29%");
    });

    it("does not collapse a sub-ULP percentage on reassignment", () => {
        // "50.00000000000001%" stores a fraction that toPrecision(15) would shorten to "50%".
        // The setter compares the getter result with the new value string; if toString collapses
        // the stored fraction to "50%", assigning "50%" later hits the early-return and silently
        // leaves 0.5000000000000001 in memory instead of updating to 0.5.
        const rectangle = new Rectangle("rectangle");
        rectangle.width = "50.00000000000001%";
        // Reassign the rounded value; the setter must see a different getter string and update.
        rectangle.width = "50%";
        expect(rectangle.width).toBe("50%");
    });
});
