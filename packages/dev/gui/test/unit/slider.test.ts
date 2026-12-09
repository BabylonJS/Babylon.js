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
});
