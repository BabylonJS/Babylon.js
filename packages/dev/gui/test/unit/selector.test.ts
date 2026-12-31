import { describe, expect, it } from "vitest";
import { SelectionPanel, SliderGroup } from "../../src/2D/controls/selector";
import { type Slider } from "../../src/2D/controls/sliders/slider";
import { type TextBlock } from "../../src/2D/controls/textBlock";
// Adds Control.AddHeader
import "../../src/2D/controls/statics";

function getSlider(group: SliderGroup, index: number): Slider {
    return group.selectors[index].children[1] as Slider;
}

function getLabel(group: SliderGroup, index: number): string {
    return (group.selectors[index].children[0] as TextBlock).text;
}

describe("SliderGroup", () => {
    it("starts at the given value when it is above 100", () => {
        const group = new SliderGroup("sliders");

        group.addSlider("Angle", () => {}, "degrees", 0, 360, 180);

        expect(getSlider(group, 0).value).toBe(180);
        expect(getLabel(group, 0)).toBe("Angle: 180 degrees");
    });

    it("starts at the given value when it is below 0", () => {
        const group = new SliderGroup("sliders");
        const panel = new SelectionPanel("panel", [group]);

        panel.addToGroupSlider(0, "Temperature", () => {}, "C", -50, 50, -20);

        expect(getSlider(group, 0).value).toBe(-20);
        expect(getLabel(group, 0)).toBe("Temperature: -20 C");
    });

    it("clamps the given value to the range", () => {
        const group = new SliderGroup("sliders");

        group.addSlider("Speed", () => {}, "m/s", 200, 300, 500);

        expect(getSlider(group, 0).value).toBe(300);
    });
});
