import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Color3 } from "core/Maths/math.color";
import { Scene } from "core/scene";
import { AdvancedDynamicTexture } from "../../src/2D/advancedDynamicTexture";
import { ColorPicker } from "../../src/2D/controls/colorpicker";
import { Control } from "../../src/2D/controls/control";
import { type InputText } from "../../src/2D/controls/inputText";

describe("ColorPicker dialog", () => {
    let engine: NullEngine;
    let texture: AdvancedDynamicTexture;

    beforeEach(() => {
        vi.stubGlobal("window", { innerWidth: 1280, innerHeight: 720 });
        engine = new NullEngine();
        vi.spyOn(engine, "createCanvas").mockImplementation((width, height) => ({
            width,
            height,
            getContext: vi.fn().mockReturnValue({ font: "", globalAlpha: 1, measureText: () => ({ width: 0 }) }),
            toDataURL: vi.fn(),
        }));
        vi.spyOn(Control, "_GetFontOffset").mockImplementation(() => ({ ascent: 12, height: 16, descent: 4 }));
        texture = new AdvancedDynamicTexture("gui", 1280, 720, new Scene(engine));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        engine.dispose();
        vi.restoreAllMocks();
    });

    function getControl<T extends Control>(name: string): T {
        return texture.getDescendants(false).find((control) => control.name === name) as T;
    }

    it("shows the same 0-255 values in the integer fields as in the hex field", () => {
        void ColorPicker.ShowPickerDialogAsync(texture, { savedColors: [] });
        const picker = getControl<ColorPicker>("GUI Color Picker");

        // pick a color on the wheel
        picker.onPointerDownObservable.notifyObservers(null as any);
        picker.value = new Color3(0.5, 0.999, 0.2);

        const hex = getControl<InputText>("hexField").text;
        expect(hex).toBe("80FF33");
        expect(getControl<InputText>("rIntField").text).toBe(String(parseInt(hex.substring(0, 2), 16)));
        expect(getControl<InputText>("gIntField").text).toBe(String(parseInt(hex.substring(2, 4), 16)));
        expect(getControl<InputText>("bIntField").text).toBe(String(parseInt(hex.substring(4, 6), 16)));
    });
});
