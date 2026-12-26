import { describe, expect, it } from "vitest";

import { ColorCurves } from "core/Materials/colorCurves";

describe("ColorCurves", () => {
    const groups = ["global", "highlights", "midtones", "shadows"] as const;

    function CreateCurves(): ColorCurves {
        const curves = new ColorCurves();
        groups.forEach((group, index) => {
            curves[`${group}Hue`] = 40 + index;
            curves[`${group}Density`] = 50 + index;
            curves[`${group}Saturation`] = 60 + index;
            curves[`${group}Exposure`] = 70 + index;
        });
        return curves;
    }

    function ExpectCurves(curves: ColorCurves) {
        groups.forEach((group, index) => {
            expect(curves[`${group}Hue`], `${group}Hue`).toBe(40 + index);
            expect(curves[`${group}Density`], `${group}Density`).toBe(50 + index);
            expect(curves[`${group}Saturation`], `${group}Saturation`).toBe(60 + index);
            expect(curves[`${group}Exposure`], `${group}Exposure`).toBe(70 + index);
        });
    }

    it("keeps every value when it is cloned", () => {
        ExpectCurves(CreateCurves().clone());
    });

    it("keeps every value when it is serialized and parsed", () => {
        ExpectCurves(ColorCurves.Parse(JSON.parse(JSON.stringify(CreateCurves().serialize()))));
    });
});
