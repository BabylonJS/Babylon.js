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
});
