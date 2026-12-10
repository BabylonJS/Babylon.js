import { describe, expect, it } from "vitest";
import { Slider } from "../../src/2D/controls/sliders/slider";

function createSlider(minimum: number, maximum: number, step: number): Slider {
    const slider = new Slider("slider");
    slider.minimum = minimum;
    slider.maximum = maximum;
    slider.step = step;
    // A 100px wide slider at the origin, so pointer x maps linearly from minimum to maximum
    slider._currentMeasure.copyFromFloats(0, 0, 100, 20);
    return slider;
}

function dragTo(slider: Slider, x: number): number {
    slider["_updateValueFromPointer"](x, 10);
    return slider.value;
}

describe("Slider step", () => {
    it("snaps to steps counted from minimum", () => {
        const slider = createSlider(0.5, 10.5, 1);

        expect(dragTo(slider, 0)).toBe(0.5);
        expect(dragTo(slider, 11)).toBe(1.5);
        expect(dragTo(slider, 46)).toBe(5.5);
        expect(dragTo(slider, 100)).toBe(10.5);
    });

    it("does not return floating-point noise for decimal steps", () => {
        const slider = createSlider(0, 1, 0.1);

        expect(dragTo(slider, 30)).toBe(0.3);
        expect(dragTo(slider, 70)).toBe(0.7);
    });

    it("keeps whole-number steps from a zero minimum unchanged", () => {
        const slider = createSlider(0, 100, 5);

        expect(dragTo(slider, 12)).toBe(10);
        expect(dragTo(slider, 13)).toBe(15);
    });

    it("maximum is reachable when the range is not a multiple of step", () => {
        // Grid: 3, 8 (next would be 13, beyond maximum=10).
        // The far end of the track should select maximum (10), not 8.
        const slider = createSlider(3, 10, 5);

        expect(dragTo(slider, 100)).toBe(10);
        expect(dragTo(slider, 0)).toBe(3);
        // Positions near the end snap to whichever of 8 and 10 is nearer, with 9 as the midpoint
        expect(dragTo(slider, 80)).toBe(8);
        expect(dragTo(slider, 86)).toBe(10);
        expect(dragTo(slider, 99)).toBe(10);
        expect(dragTo(slider, 50)).toBe(8);
        expect(dragTo(slider, 20)).toBe(3);
    });

    it("keeps plain rounding just below the midpoint of a whole-number grid", () => {
        const slider = createSlider(0, 1, 1);

        expect(dragTo(slider, 49.99999999999999)).toBe(0);
        expect(dragTo(slider, 50)).toBe(1);
        expect(dragTo(slider, 50.00000000000001)).toBe(1);
    });

    it("rounds midpoint upward for decimal steps (tie-break direction)", () => {
        // x=15 on a 100px track with min=0.1, max=1.1, step=0.1 puts the pointer
        // exactly halfway between 0.2 and 0.3. The result must be 0.3 (round-half-up).
        const slider = createSlider(0.1, 1.1, 0.1);

        expect(dragTo(slider, 15)).toBe(0.3);
        expect(dragTo(slider, 14.99)).toBe(0.2);
        expect(dragTo(slider, 15.01)).toBe(0.3);
        expect(dragTo(slider, 14)).toBe(0.2);
        expect(dragTo(slider, 16)).toBe(0.3);
        // The same tie far from minimum, where the index is large: 95.1 is halfway between 95.05 and 95.15
        const wide = createSlider(0.05, 100.05, 0.1);
        expect(dragTo(wide, 95.05)).toBe(95.15);
        expect(dragTo(wide, 95.04)).toBe(95.05);
    });

    it("preserves a subnormal step without collapsing to minimum", () => {
        // With step = 1e-21 the grid needs 21 decimal places, beyond toFixed(20).
        // The cleaned value must be 2e-21, not 0.
        const slider = createSlider(0, 4e-21, 1e-21);

        expect(dragTo(slider, 50)).toBe(2e-21);
        expect(dragTo(slider, 60)).toBe(2e-21);
        expect(dragTo(slider, 30)).toBe(1e-21);
    });
});
