import { describe, expect, it } from "vitest";
import { Image } from "../../src/2D/controls/image";
import { ImageBasedSlider } from "../../src/2D/controls/sliders/imageBasedSlider";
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

describe("ImageBasedSlider serialization", () => {
    it("round-trips a slider with only a thumb image", () => {
        const slider = new ImageBasedSlider("slider");
        slider.thumbImage = new Image("sapcoin");
        const serialized = {};
        slider.serialize(serialized);

        const parsed = new ImageBasedSlider();
        parsed.parse(serialized);
        expect(parsed.thumbImage.name).toBe("sapcoin");
        expect(parsed.backgroundImage).toBeUndefined();
        expect(parsed.valueBarImage).toBeUndefined();
    });

    it("only includes non-serializable images when forced", () => {
        const slider = new ImageBasedSlider("slider");
        slider.backgroundImage = new Image("danube");
        slider.backgroundImage.isSerializable = false;
        const serialized = {};
        slider.serialize(serialized);
        expect(serialized).not.toHaveProperty("backgroundImage");
        expect((slider.clone() as ImageBasedSlider).backgroundImage.name).toBe("danube");
    });

    it.each([true, false])("keeps displayThumb: %s for a thumb image assigned after a copy", (displayThumb) => {
        const slider = new ImageBasedSlider("slider");
        slider.displayThumb = displayThumb;
        const serialized = {};
        slider.serialize(serialized);
        const parsed = new ImageBasedSlider();
        parsed.parse(serialized);

        for (const copy of [parsed, slider.clone() as ImageBasedSlider]) {
            expect(copy.displayThumb).toBe(false);
            copy.thumbImage = new Image("second berlingo");
            expect(copy.displayThumb).toBe(displayThumb);
        }
    });
});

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

    it("selects maximum at the end of the track when the range is not a multiple of step", () => {
        // Grid: 3, 8 (next would be 13, beyond maximum=10). Interior positions round to the grid,
        // and only the far end of the track selects maximum.
        const slider = createSlider(3, 10, 5);

        expect(dragTo(slider, 100)).toBe(10);
        expect(dragTo(slider, 0)).toBe(3);
        expect(dragTo(slider, 80)).toBe(8);
        expect(dragTo(slider, 99)).toBe(8);
        expect(dragTo(slider, 50)).toBe(8);
        expect(dragTo(slider, 20)).toBe(3);
    });

    it("keeps plain rounding on a range that is not a multiple of step", () => {
        // Grid: 0, 5, and 10 clamped to maximum=9
        const slider = createSlider(0, 9, 5);

        expect(dragTo(slider, 80)).toBe(5);
        expect(dragTo(slider, 83)).toBe(5);
        expect(dragTo(slider, 84)).toBe(9);
        expect(dragTo(slider, 100)).toBe(9);
    });

    it("selects maximum at the end of the track for a decimal maximum off the grid", () => {
        const slider = createSlider(-10, 2.000000000000001, 3);

        expect(dragTo(slider, 100)).toBe(2.000000000000001);
        expect(dragTo(slider, 99)).toBe(2);
        expect(dragTo(slider, 0)).toBe(-10);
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
        // The same tie far from minimum, where the index is large: x = 95.25 is exactly index 952.5, halfway between
        // 95.25 and 95.35. (x = 95.05 is not a tie: the double nearest to 95.05 is just below the midpoint.)
        const wide = createSlider(0.05, 100.05, 0.1);
        expect(dragTo(wide, 95.25)).toBe(95.35);
        expect(dragTo(wide, 95.24)).toBe(95.25);
        expect(dragTo(wide, 95.05)).toBe(95.05);
    });

    it("keeps exact ties on a signed range", () => {
        // x=85 is exactly halfway between -0.2 and -0.1
        const slider = createSlider(-1, 0, 0.1);

        expect(dragTo(slider, 85)).toBe(-0.1);
        expect(dragTo(slider, 84)).toBe(-0.2);
        expect(dragTo(slider, 86)).toBe(-0.1);
    });

    it("removes floating-point noise when only maximum has many decimals", () => {
        const slider = createSlider(0, 1.0000000000000002, 0.1);

        expect(dragTo(slider, 30)).toBe(0.3);
        expect(dragTo(slider, 70)).toBe(0.7);
        expect(dragTo(slider, 100)).toBe(1.0000000000000002);
    });

    it("lands exactly on a tick when the grid has no exact decimal form", () => {
        const minimum = 2 ** 52;
        const large = createSlider(minimum, minimum + 4, 1);
        expect(dragTo(large, 50)).toBe(minimum + 2);
        expect(dragTo(large, 37.5)).toBe(minimum + 2);
        expect(dragTo(large, 62.5)).toBe(minimum + 3);

        const tiny = createSlider(0, 4 * Number.MIN_VALUE, Number.MIN_VALUE);
        expect(dragTo(tiny, 50)).toBe(2 * Number.MIN_VALUE);
        expect(dragTo(tiny, 37.5)).toBe(2 * Number.MIN_VALUE);
        expect(dragTo(tiny, 30)).toBe(Number.MIN_VALUE);
    });

    it("keeps the tie direction of a negative step", () => {
        // x=12.5 is exactly halfway between 0.5 and 1
        const negative = createSlider(0.5, 2.5, -0.5);
        expect(dragTo(negative, 12.5)).toBe(0.5);
        expect(dragTo(negative, 13)).toBe(1);

        const positive = createSlider(0.5, 2.5, 0.5);
        expect(dragTo(positive, 12.5)).toBe(1);
        expect(dragTo(positive, 12)).toBe(0.5);
    });

    it("preserves a subnormal step without collapsing to minimum", () => {
        // With step = 1e-21 the grid needs 21 decimal places, beyond toFixed(20).
        // The cleaned value must be 2e-21, not 0.
        const slider = createSlider(0, 4e-21, 1e-21);

        expect(dragTo(slider, 50)).toBe(2e-21);
        expect(dragTo(slider, 60)).toBe(2e-21);
        expect(dragTo(slider, 30)).toBe(1e-21);
    });

    it("does not overflow for large-exponent ranges", () => {
        // max - min and step are near the double exponent limit; a naive
        // position * (max - min) / (length * step) overflows to Infinity.
        const slider = createSlider(0, 2 ** 1020, 2 ** 1018);
        expect(dragTo(slider, 50)).toBe(2 ** 1019);
        expect(dragTo(slider, 25)).toBe(2 ** 1018);
        expect(dragTo(slider, 75)).toBe(3 * 2 ** 1018);
    });

    it("snaps correctly when step needs more than 15 decimal places", () => {
        // step = 1e-16 requires 16 decimal places; the old decimals>15 guard
        // returned 0 too early, collapsing all ticks to minimum.
        const slider = createSlider(0, 7e-16, 1e-16);
        expect(dragTo(slider, 100 / 7)).toBe(1e-16);
        expect(dragTo(slider, 400 / 7)).toBe(4e-16);
    });

    it("rounds a negative-step index correctly for large exact indices", () => {
        // Math.ceil(x - 0.5) loses precision when x is near 2^52;
        // -Math.round(-x) gives the right result.
        const base = 2 ** 52;
        const slider = createSlider(base, base + 4, -1);
        // Exact step indices 1.5 and 2.5: a negative step breaks ties downward
        expect(dragTo(slider, 37.5)).toBe(base + 1);
        expect(dragTo(slider, 62.5)).toBe(base + 2);
    });

    it("selects the exact center tick of a 2^53 range with a negative step", () => {
        // On a 128px track the center is the exact index 2^52 + 1; subtracting 0.5 first would round it to 2^52
        const slider = createSlider(0, 2 ** 53 + 2, -1);
        slider._currentMeasure.copyFromFloats(0, 0, 128, 20);
        expect(dragTo(slider, 64)).toBe(2 ** 52 + 1);
    });

    it("breaks an exact tie downward for a negative step above 2^52", () => {
        // Index 3.5 is exact in track space; dividing position by length first gives 3.5000000000000004
        const base = 2 ** 52;
        const slider = createSlider(base, base + 100, -1);
        expect(dragTo(slider, 3.5)).toBe(base + 3);
    });

    it("snaps a step below the smallest normal double without overflowing the step count", () => {
        // (max - min) / step overflows to Infinity, but position * range and length * step are both representable
        const slider = createSlider(0, 1, 2 ** -1024);
        expect(dragTo(slider, 50)).toBe(0.5);
        expect(dragTo(slider, 25)).toBe(0.25);
    });

    it("keeps decimal cleanup for a 16-place grid", () => {
        // 7 * 1e-16 is the double below 7e-16; scaling by the exact 10^16 recovers 7e-16
        const slider = createSlider(0, 8e-16, 1e-16);
        expect(dragTo(slider, 87.5)).toBe(7e-16);
    });

    it("does not divide by an inexact power of ten", () => {
        // 10^23 is not an exact double; dividing by it gives the double above 1.5e-22
        const slider = createSlider(0, 24e-23, 3e-23);
        expect(dragTo(slider, 62.5)).toBe(1.5e-22);
    });

    it("reconstructs a signed grid point without an intermediate rounding", () => {
        // minimum + 3 * step rounds twice in floating point and lands on the double above 3e-23
        const slider = createSlider(-6e-23, 6e-23, 3e-23);
        expect(dragTo(slider, 75)).toBe(3e-23);
        expect(dragTo(slider, 25)).toBe(-3e-23);
        expect(dragTo(slider, 50)).toBe(0);
    });

    it("rounds an exact midpoint up when the track-space products both round", () => {
        // x = 50 is exactly index 1.5, but 50 * (3 * step) and 100 * step round to a quotient just below 1.5
        const step = 1 - 2 ** -47;
        const slider = createSlider(0, 3 * step, step);
        expect(dragTo(slider, 50)).toBe(2 * step);
        expect(dragTo(slider, 50 - 2 ** -40)).toBe(step);
    });

    it("stays below a midpoint when the track-space numerator is subnormal", () => {
        // On a 1px track, x just below 0.5 is just below the midpoint between minimum and maximum
        const slider = createSlider(0, 2 ** -1022, 2 ** -1022);
        slider._currentMeasure.copyFromFloats(0, 0, 1, 20);
        expect(dragTo(slider, 0.5 - 2 ** -54)).toBe(0);
        expect(dragTo(slider, 0.5)).toBe(2 ** -1022);
    });

    it("does not produce NaN when the numerator underflows to subnormal in the step-count fallback", () => {
        // step = 2**-1024 is subnormal, so range/step overflows to Infinity.
        // At position = Number.MIN_VALUE the numerator (position * range) is also subnormal, and
        // the old fallback (position/length) * (range/step) gives 0 * Inf = NaN because
        // position/length rounds to 0. The reordered fallback (position*range)/(length*step) stays finite.
        const slider = createSlider(0, 1, 2 ** -1024);
        expect(dragTo(slider, Number.MIN_VALUE)).toBe(0); // step count ≈ 9e-18, rounds to index 0 = minimum
        expect(dragTo(slider, 2 ** -1023)).toBe(0);
    });

    it("snaps bounds whose difference overflows", () => {
        // maximum - minimum is 2^1024, which overflows to Infinity; x = 75 is exactly index 1.5 and rounds up
        const slider = createSlider(-(2 ** 1023), 2 ** 1023, 2 ** 1023);
        expect(dragTo(slider, 75)).toBe(2 ** 1023);
        expect(dragTo(slider, 74)).toBe(0);
        expect(dragTo(slider, 25)).toBe(0);
        expect(dragTo(slider, 24)).toBe(-(2 ** 1023));
        const widest = createSlider(-Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE / 2);
        expect(dragTo(widest, 75)).toBe(Number.MAX_VALUE / 2);
        expect(dragTo(widest, 60)).toBe(0);
    });

    it("reuses the value of the current tick while dragging within it", () => {
        const slider = createSlider(0.1, 1.1, 1 / 3);
        const first = dragTo(slider, 30);
        expect(dragTo(slider, 31)).toBe(first);
        slider.minimum = 0;
        expect(dragTo(slider, 31)).toBe(1 / 3);
    });

    it("computes a fractional-step grid with zero minimum without exact decimal form", () => {
        // step = 1/3 has no exact decimal form; minimum = 0 so value = index * step (single
        // multiplication, no ExactToDouble allocation on each drag)
        const slider = createSlider(0, 1, 1 / 3);
        expect(dragTo(slider, 20)).toBe(1 / 3); // index 1
        expect(dragTo(slider, 70)).toBe(2 / 3); // index 2
    });
});
