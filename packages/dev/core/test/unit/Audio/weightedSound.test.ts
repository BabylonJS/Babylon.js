import { describe, expect, it, vi } from "vitest";
import { type Sound } from "core/Audio/sound";
import { WeightedSound } from "core/Audio/weightedsound";
import { Observable } from "core/Misc/observable";

function CreateMockSound(): Sound & { setVolume: ReturnType<typeof vi.fn> } {
    return {
        onEndedObservable: new Observable(),
        setVolume: vi.fn(),
    } as unknown as Sound & { setVolume: ReturnType<typeof vi.fn> };
}

describe("WeightedSound", () => {
    it("updates stored volume and forwards subsequent changes including restoring to initial value", () => {
        const first = CreateMockSound();
        const second = CreateMockSound();
        const ws = new WeightedSound(false, [first, second], [1, 1]);

        expect(ws.volume).toBe(1);

        ws.volume = 0.5;
        expect(ws.volume).toBe(0.5);
        expect(first.setVolume).toHaveBeenCalledTimes(1);
        expect(first.setVolume).toHaveBeenLastCalledWith(0.5);
        expect(second.setVolume).toHaveBeenCalledTimes(1);
        expect(second.setVolume).toHaveBeenLastCalledWith(0.5);

        // Same value should be a no-op
        ws.volume = 0.5;
        expect(first.setVolume).toHaveBeenCalledTimes(1);
        expect(second.setVolume).toHaveBeenCalledTimes(1);

        // Restoring to initial value (1) must forward to wrapped sounds
        ws.volume = 1;
        expect(ws.volume).toBe(1);
        expect(first.setVolume).toHaveBeenCalledTimes(2);
        expect(first.setVolume).toHaveBeenLastCalledWith(1);
        expect(second.setVolume).toHaveBeenCalledTimes(2);
        expect(second.setVolume).toHaveBeenLastCalledWith(1);
    });
});
