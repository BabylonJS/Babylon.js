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
