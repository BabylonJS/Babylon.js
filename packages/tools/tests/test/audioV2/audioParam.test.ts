import { InitAudioV2Tests, VolumePrecision } from "./utils/audioV2.utils";

import { expect, type Page, test } from "@playwright/test";

InitAudioV2Tests(true, false);

type Step =
    | { do: "play" | "stop" | "measure" }
    | { do: "wait"; seconds: number }
    | { do: "setVolume"; volume: number; duration?: number }
    /** Sets the value of the volume's `AudioParam` without using Babylon.js. */
    | { do: "setGain"; gain: number };

/**
 * Creates a sound and runs the given steps.
 *
 * @returns the volumes heard at the `measure` steps
 */
const EvaluateHeardVolumesAsync = async (page: Page, steps: Step[]): Promise<number[]> => {
    return await page.evaluate(
        async ({ steps }) => {
            const engine = await AudioV2Test.CreateAudioEngineAsync("Realtime");
            const sound = await AudioV2Test.CreateSoundAsync(audioTestConfig.pulseTrainSoundFile);

            const analyser = new AnalyserNode(audioContext);
            (engine.mainOut as any)._inNode.connect(analyser);
            analyser.connect(audioContext.destination);

            const volumes: number[] = [];

            for (const step of steps) {
                if (step.do === "play") {
                    sound.play();
                } else if (step.do === "stop") {
                    sound.stop();
                } else if (step.do === "setVolume") {
                    sound.setVolume(step.volume, step.duration === undefined ? null : { duration: step.duration });
                } else if (step.do === "setGain") {
                    (sound as any)._subGraph.getSubNode("Volume").node.gain.value = step.gain;
                } else if (step.do === "wait") {
                    // The audio clock can be late when the audio context starts, so don't rely on timers.
                    const endTime = audioContext.currentTime + step.seconds;
                    while (audioContext.currentTime < endTime) {
                        await AudioV2Test.WaitAsync(0.01);
                    }
                } else {
                    const samples = new Float32Array(analyser.fftSize);
                    analyser.getFloatTimeDomainData(samples);

                    // The sound is a square wave with an amplitude of 0.1.
                    volumes.push(samples.reduce((sum, sample) => sum + Math.abs(sample), 0) / samples.length / 0.1);
                }
            }

            return volumes;
        },
        { steps }
    );
};

test.describe(`AudioParam`, () => {
    test("Audio parameter should not throw error when given `NaN` value", async ({ page }) => {
        const result = await page.evaluate(async () => {
            await AudioV2Test.CreateAudioEngineAsync();
            const sound = await AudioV2Test.CreateSoundAsync(audioTestConfig.pulsed3CountSoundFile, { autoplay: true, loop: true });

            let error = null;
            try {
                sound.volume = NaN;
            } catch (e) {
                error = (e as Error).message;
            }

            return error;
        });

        expect(result).toBe(null);
    });

    test("Audio parameter should not throw error when given `Infinity` value", async ({ page }) => {
        const result = await page.evaluate(async () => {
            await AudioV2Test.CreateAudioEngineAsync();
            const sound = await AudioV2Test.CreateSoundAsync(audioTestConfig.pulsed3CountSoundFile, { autoplay: true, loop: true });

            let error = null;
            try {
                sound.volume = Infinity;
            } catch (e) {
                error = (e as Error).message;
            }

            return error;
        });

        expect(result).toBe(null);
    });

    test("Audio parameter should not throw error when given `-Infinity` value", async ({ page }) => {
        const result = await page.evaluate(async () => {
            await AudioV2Test.CreateAudioEngineAsync();
            const sound = await AudioV2Test.CreateSoundAsync(audioTestConfig.pulsed3CountSoundFile, { autoplay: true, loop: true });

            let error = null;
            try {
                sound.volume = -Infinity;
            } catch (e) {
                error = (e as Error).message;
            }

            return error;
        });

        expect(result).toBe(null);
    });

    test("Changing `volume` after a sound is stopped should be heard the next time it is played", async ({ page }) => {
        const [volume] = await EvaluateHeardVolumesAsync(page, [
            { do: "play" },
            { do: "wait", seconds: 0.5 },
            { do: "stop" },
            { do: "wait", seconds: 0.2 },
            { do: "setVolume", volume: 0.3 },
            { do: "wait", seconds: 0.2 },
            { do: "play" },
            { do: "wait", seconds: 0.5 },
            { do: "measure" },
        ]);

        expect(volume).toBeCloseTo(0.3, VolumePrecision);
    });

    test("Ramping `volume` after changing it while a sound is stopped should start at the changed volume once it is playing", async ({ page }) => {
        const [volume] = await EvaluateHeardVolumesAsync(page, [
            { do: "play" },
            { do: "wait", seconds: 0.5 },
            { do: "stop" },
            { do: "wait", seconds: 0.2 },
            { do: "setVolume", volume: 0 },
            { do: "wait", seconds: 0.2 },
            { do: "play" },
            { do: "wait", seconds: 0.2 },
            { do: "setVolume", volume: 1, duration: 2 },
            { do: "wait", seconds: 0.5 },
            { do: "measure" },
        ]);

        expect(volume).toBeGreaterThan(0.1);
        expect(volume).toBeLessThan(0.5);
    });

    test("Ramping `volume` after a sound is stopped during a ramp should start at the volume heard", async ({ page }) => {
        const [before, after] = await EvaluateHeardVolumesAsync(page, [
            { do: "play" },
            { do: "wait", seconds: 0.5 },
            { do: "setVolume", volume: 0, duration: 1 },
            { do: "wait", seconds: 0.3 },
            { do: "stop" },
            { do: "wait", seconds: 1 },
            { do: "play" },
            { do: "wait", seconds: 0.2 },
            { do: "measure" },
            { do: "setVolume", volume: 1, duration: 2 },
            { do: "wait", seconds: 0.05 },
            { do: "measure" },
        ]);

        expect(Math.abs(after - before)).toBeLessThan(0.15);
    });

    test("Ramping `volume` after setting its `AudioParam` directly should start at the volume heard", async ({ page }) => {
        const [before, after] = await EvaluateHeardVolumesAsync(page, [
            { do: "play" },
            { do: "wait", seconds: 0.5 },
            { do: "setVolume", volume: 0.7, duration: 0.1 },
            { do: "wait", seconds: 0.3 },
            { do: "setGain", gain: 0.2 },
            { do: "wait", seconds: 0.2 },
            { do: "measure" },
            { do: "setVolume", volume: 1, duration: 2 },
            { do: "wait", seconds: 0.05 },
            { do: "measure" },
        ]);

        expect(before).toBeCloseTo(0.2, VolumePrecision);
        expect(Math.abs(after - before)).toBeLessThan(0.15);
    });
});
