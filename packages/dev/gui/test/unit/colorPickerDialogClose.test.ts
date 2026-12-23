import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Color3 } from "core/Maths/math.color";
import { Scene } from "core/scene";
import { AdvancedDynamicTexture } from "../../src/2D/advancedDynamicTexture";
import { type Button } from "../../src/2D/controls/button";
import { ColorPicker } from "../../src/2D/controls/colorpicker";
import { Control } from "../../src/2D/controls/control";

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

    it("can pick a color and close with OK when opened without saved colors", async () => {
        const result = ColorPicker.ShowPickerDialogAsync(texture, { lastColor: "#336699" });
        const picker = getControl<ColorPicker>("GUI Color Picker");

        // pick a color on the wheel, then press OK
        picker.onPointerDownObservable.notifyObservers(null as any);
        picker.value = Color3.FromHexString("#80FF33");
        getControl<Button>("butOK").onPointerClickObservable.notifyObservers(null as any);

        await expect(result).resolves.toEqual({ pickedColor: "#80FF33" });
        expect(getControl("Dialog Container")).toBeUndefined();
    });

    it("can close with Cancel when opened without saved colors", async () => {
        const result = ColorPicker.ShowPickerDialogAsync(texture, { lastColor: "#336699" });

        getControl<Button>("butCancel").onPointerClickObservable.notifyObservers(null as any);

        await expect(result).resolves.toEqual({ pickedColor: "#336699" });
    });
});
