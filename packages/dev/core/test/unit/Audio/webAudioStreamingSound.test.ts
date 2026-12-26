import { type AudioEngineV2 } from "core/AudioV2/abstractAudio/audioEngineV2";
import { type StreamingSound } from "core/AudioV2/abstractAudio/streamingSound";
import { SoundState } from "core/AudioV2/soundState";
import { CreateAudioEngineAsync } from "core/AudioV2/webAudio/webAudioEngine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The engine imports these on demand. Loading them here keeps that time out of the hook timeout.
import "core/AudioV2/webAudio/webAudioMainBus";
import "core/AudioV2/webAudio/webAudioStreamingSound";

class AudioNodeMock {
    public gain = { value: 1, cancelScheduledValues: () => {}, setValueAtTime: () => {}, setValueCurveAtTime: () => {} };
    public connect() {}
    public disconnect() {}
}

class AudioContextMock extends EventTarget {
    public currentTime = 0;
    public destination = new AudioNodeMock();
    public state = "running";
    public async close() {}
    public async resume() {}
}

class MediaElementMock extends EventTarget {
    public children = [];
    public currentSrc = "";
    public currentTime = 0;
    public loop = false;
    public paused = true;
    private _pendingPlays: { resolve: () => void; reject: (reason: Error) => void }[] = [];

    public load() {}

    // eslint-disable-next-line @typescript-eslint/promise-function-async
    public play(): Promise<void> {
        this.paused = false;
        return new Promise((resolve, reject) => this._pendingPlays.push({ resolve, reject }));
    }

    // Per the HTML spec, pausing rejects the `play` promises that are still pending.
    public pause() {
        this.paused = true;
        this.rejectPendingPlays("AbortError");
    }

    public resolvePendingPlays() {
        this._pendingPlays.splice(0).forEach(({ resolve }) => resolve());
    }

    public rejectPendingPlays(name: string) {
        this._pendingPlays.splice(0).forEach(({ reject }) => reject(Object.assign(new Error(name), { name })));
    }
}

const FlushPromises = async () => await new Promise((resolve) => setTimeout(resolve, 0));

describe("WebAudio streaming sound", () => {
    let audioContext: AudioContextMock;
    let click: () => void;
    let engine: AudioEngineV2;
    let mediaElement: MediaElementMock;

    beforeEach(async () => {
        vi.stubGlobal("AudioContext", AudioContextMock);
        vi.stubGlobal("OfflineAudioContext", class {});
        vi.stubGlobal("GainNode", AudioNodeMock);
        vi.stubGlobal("MediaElementAudioSourceNode", AudioNodeMock);
        vi.stubGlobal("HTMLMediaElement", MediaElementMock);
        vi.stubGlobal("document", {
            addEventListener: (_type: string, listener: () => void) => (click = listener),
            removeEventListener: () => {},
        });

        audioContext = new AudioContextMock();
        mediaElement = new MediaElementMock();
        engine = await CreateAudioEngineAsync({ audioContext: audioContext as any, disableDefaultUI: true, disableIOSRingerSwitchWorkaround: true });
    });

    afterEach(() => {
        engine.dispose();
        vi.unstubAllGlobals();
    });

    const createSoundAsync = async (): Promise<StreamingSound> => await engine.createStreamingSoundAsync("", mediaElement as any, { loop: true, preloadCount: 0 });

    const finishLoadingAsync = async () => {
        mediaElement.dispatchEvent(new Event("canplaythrough"));
        await FlushPromises();
    };

    it("stays paused when paused before it finishes loading", async () => {
        const sound = await createSoundAsync();

        sound.play();
        sound.pause();
        await finishLoadingAsync();

        expect(mediaElement.paused).toBe(true);
        expect(sound.state).toBe(SoundState.Paused);
        expect(sound.currentTime).toBe(0);

        sound.resume();
        expect(mediaElement.paused).toBe(false);
    });

    it("plays once when paused and resumed before it finishes loading", async () => {
        const sound = await createSoundAsync();
        const play = vi.spyOn(mediaElement, "play");

        sound.play();
        sound.pause();
        sound.resume();
        await finishLoadingAsync();

        expect(play).toHaveBeenCalledTimes(1);
        expect(mediaElement.paused).toBe(false);
    });

    it("stays paused on a user gesture and can be resumed when paused before playback begins", async () => {
        const sound = await createSoundAsync();

        sound.play();
        await finishLoadingAsync();
        sound.pause();
        await FlushPromises();

        click();
        await FlushPromises();
        expect(mediaElement.paused).toBe(true);

        sound.resume();
        expect(mediaElement.paused).toBe(false);
    });

    it("can be paused after seeking before playback begins", async () => {
        const sound = await createSoundAsync();

        sound.play();
        await finishLoadingAsync();
        sound.currentTime = 5;
        await FlushPromises();
        mediaElement.resolvePendingPlays();
        await FlushPromises();
        expect(mediaElement.paused).toBe(false);

        sound.pause();
        expect(mediaElement.paused).toBe(true);
    });

    it("retries on a user gesture when the browser blocks playback", async () => {
        const sound = await createSoundAsync();
        const play = vi.spyOn(mediaElement, "play");

        sound.play();
        await finishLoadingAsync();
        mediaElement.rejectPendingPlays("NotAllowedError");
        await FlushPromises();

        click();
        await FlushPromises();
        expect(play).toHaveBeenCalledTimes(2);
    });
});
