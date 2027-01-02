import { AudioParameterRampShape } from "core/AudioV2/audioParameter";
import { type _WebAudioParameterComponent } from "core/AudioV2/webAudio/components/webAudioParameterComponent";
import { type _WebAudioEngine } from "core/AudioV2/webAudio/webAudioEngine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("WebAudioParameterComponent", () => {
    const rampDuration = 0.01;
    const chromeUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

    let engine: { currentTime: number; parameterRampDuration: number };
    let param: { value: number; cancelScheduledValues: any; setValueAtTime: any; setValueCurveAtTime: any };

    let componentClass: typeof _WebAudioParameterComponent;

    // The browser is only checked once, when the module is loaded.
    async function loadComponentAsync(navigator: { userAgent?: string } | undefined): Promise<void> {
        vi.resetModules();
        vi.stubGlobal("navigator", navigator);
        componentClass = (await import("core/AudioV2/webAudio/components/webAudioParameterComponent"))._WebAudioParameterComponent;
    }

    beforeEach(async () => {
        await loadComponentAsync({ userAgent: chromeUserAgent });

        engine = { currentTime: 1, parameterRampDuration: rampDuration };

        // `value` is never updated by the scheduled events, like in Chromium when no sound is playing.
        param = { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), setValueCurveAtTime: vi.fn() };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function createComponent(): _WebAudioParameterComponent {
        return new componentClass(engine as unknown as _WebAudioEngine, param as unknown as AudioParam);
    }

    it("ramps to the target value and sets it when the ramp ends", () => {
        createComponent().targetValue = 0.3;

        const [curve, startTime, duration] = param.setValueCurveAtTime.mock.calls[0];
        expect(curve[0]).toBeCloseTo(1);
        expect(curve[curve.length - 1]).toBeCloseTo(0.3);
        expect(startTime).toBe(1);
        expect(duration).toBe(rampDuration);
        expect(param.setValueAtTime.mock.calls).toEqual([[0.3, 1 + rampDuration]]);
    });

    describe("when time advances while the ramp is scheduled", () => {
        const overlapError = new Error("setValueAtTime overlaps setValueCurveAtTime");

        beforeEach(() => {
            param.setValueCurveAtTime.mockImplementation(() => {
                engine.currentTime = 1.005;
            });
        });

        it("sets the target value exactly when the ramp ends", () => {
            createComponent().targetValue = 0.3;

            expect(param.setValueAtTime.mock.calls).toEqual([[0.3, 1 + rampDuration]]);
        });

        it("keeps the ramp when the browser does not allow the target value to be set when it ends", async () => {
            const { Logger } = await import("core/Misc/logger");
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            param.setValueAtTime.mockImplementation(() => {
                throw overlapError;
            });

            expect(() => {
                createComponent().targetValue = 0.3;
            }).not.toThrow();

            expect(param.setValueCurveAtTime).toHaveBeenCalledTimes(1);
            expect(param.setValueAtTime.mock.calls).toEqual([[0.3, 1 + rampDuration]]);
            expect(warn).not.toHaveBeenCalled();
        });
    });

    it("only sets the value when the shape is none", () => {
        createComponent().setTargetValue(0.3, { shape: AudioParameterRampShape.None });

        expect(param.value).toBe(0.3);
        expect(param.setValueCurveAtTime).not.toHaveBeenCalled();
        expect(param.setValueAtTime).not.toHaveBeenCalled();
    });

    it.each([
        ["Edge", `${chromeUserAgent} Edg/150.0.0.0`],
        ["Electron", "Mozilla/5.0 (X11; Linux x64) AppleWebKit/537.36 (KHTML, like Gecko) App/1.0.0 Chrome/150.0.0.0 Electron/43.0.0 Safari/537.36"],
        ["Chrome on Android", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36"],
        ["Android WebView", "Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/150.0.0.0 Mobile Safari/537.36"],
    ])("sets the target value when the ramp ends in %s", async (_name, userAgent) => {
        await loadComponentAsync({ userAgent });

        createComponent().targetValue = 0.3;

        expect(param.setValueAtTime.mock.calls).toEqual([[0.3, 1 + rampDuration]]);
    });

    it.each([
        ["Firefox", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0" }],
        ["Safari", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15" }],
        [
            "Chrome on iOS",
            { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.0.0 Mobile/15E148 Safari/604.1" },
        ],
        ["an environment without a user agent", {}],
        ["an environment without a navigator", undefined],
    ])("only schedules the ramp in %s", async (_name, navigator) => {
        await loadComponentAsync(navigator);

        createComponent().targetValue = 0.3;

        expect(param.setValueCurveAtTime).toHaveBeenCalledTimes(1);
        expect(param.setValueAtTime).not.toHaveBeenCalled();
    });

    it("starts at the current value when a sound was stopped during the previous ramp", () => {
        const component = createComponent();
        component.setTargetValue(0, { duration: 0.5 });
        param.value = 0.6;
        engine.currentTime = 2;

        expect(component.value).toBe(0.6);

        component.targetValue = 1;

        expect(param.setValueCurveAtTime.mock.calls[1][0][0]).toBeCloseTo(0.6);
    });

    // 1 is the value the first ramp starts at.
    it.each([0.2, 1])("starts at %f when it was set without using the component after a ramp has ended", (value) => {
        const component = createComponent();
        component.targetValue = 0.7;
        engine.currentTime = 2;
        param.value = value;

        expect(component.value).toBe(value);

        component.targetValue = 0;

        expect(param.setValueCurveAtTime.mock.calls[1][0][0]).toBeCloseTo(value);
    });

    it("starts at the current value when a ramp has not ended", () => {
        const component = createComponent();
        component.setTargetValue(0, { duration: 1 });
        engine.currentTime = 1.5;
        param.value = 0.5;

        component.targetValue = 1;

        expect(param.setValueCurveAtTime.mock.calls[1][0][0]).toBeCloseTo(0.5);
    });

    it("starts at the current value when the previous ramp failed", () => {
        const component = createComponent();
        component.targetValue = 0.3;
        engine.currentTime = 2;
        param.value = 0.3;
        param.setValueCurveAtTime.mockImplementationOnce(() => {
            throw new Error("Can't add events during a curve event");
        });
        param.setValueAtTime.mockClear();
        component.targetValue = 0.8;

        expect(param.setValueAtTime).not.toHaveBeenCalled();

        component.targetValue = 1;

        expect(param.setValueCurveAtTime.mock.calls[2][0][0]).toBeCloseTo(0.3);
    });

    it("starts at the current value when it was set without using the component", () => {
        const component = createComponent();
        param.value = 0.6;

        component.targetValue = 1;

        expect(param.setValueCurveAtTime.mock.calls[0][0][0]).toBeCloseTo(0.6);
    });
});
