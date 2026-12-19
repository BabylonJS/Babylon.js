import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { Texture } from "core/Materials/Textures/texture";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";

describe("SpriteManager scene readiness", () => {
    let engine: NullEngine;
    let scene: Scene;
    let completePackedDataLoad: (data: string) => void;
    let failPackedDataLoad: () => void;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        vi.spyOn(Tools, "LoadFile").mockImplementation((_url, onSuccess, _onProgress, _offlineProvider, _useArrayBuffer, onError) => {
            completePackedDataLoad = (data) => onSuccess(data);
            failPackedDataLoad = () => onError?.();
            return null as any;
        });
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    async function waitForShaders(manager: SpriteManager) {
        await vi.waitFor(() => expect((manager.spriteRenderer as any)._shadersLoaded).toBe(true));
    }

    async function createPackedManager() {
        const manager = new SpriteManager("sprites", "", 1, 16, scene, 0.01, Texture.TRILINEAR_SAMPLINGMODE, true);
        new Sprite("sprite", manager);
        await waitForShaders(manager);
        vi.spyOn(manager.spriteRenderer, "isReady").mockReturnValue(true);
        return manager;
    }

    it("keeps the scene unready while packed sprite data is loading", async () => {
        await createPackedManager();

        expect(scene.isReady()).toBe(false);

        completePackedDataLoad('{"frames":{"sprite":{"frame":{"x":0,"y":0,"w":16,"h":16}}}}');

        expect(scene.isReady()).toBe(true);
    });

    it("releases scene readiness when packed sprite data fails to load", async () => {
        await createPackedManager();

        expect(scene.isReady()).toBe(false);

        failPackedDataLoad();

        expect(scene.isReady()).toBe(true);
    });

    it("unregisters its scene readiness check when disposed", async () => {
        const manager = await createPackedManager();

        expect(scene.isReady()).toBe(false);

        manager.dispose();

        expect(scene.isReady()).toBe(true);
    });

    it("does not wait for managers when sprites are disabled", async () => {
        await createPackedManager();
        scene.spritesEnabled = false;

        expect(scene.isReady()).toBe(true);

        scene.spritesEnabled = true;
        expect(scene.isReady()).toBe(false);
    });

    it("does not extend scene readiness to non-packed manager resources", async () => {
        const manager = new SpriteManager("sprites", "", 1, 16, scene);
        new Sprite("sprite", manager);
        await waitForShaders(manager);
        vi.spyOn(manager.spriteRenderer, "isReady").mockReturnValue(false);

        expect(manager.isReady()).toBe(false);
        expect(scene.isReady()).toBe(true);
    });
});
