import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { Texture } from "core/Materials/Textures/texture";
import { Scene } from "core/scene";
import { SpriteManager } from "core/Sprites/spriteManager";

describe("SpriteManager serialization", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // Let the renderers load their shaders before the scene is disposed
    async function WaitForShadersAsync(...managers: SpriteManager[]) {
        for (const manager of managers) {
            await vi.waitFor(() => expect((manager.spriteRenderer as any)._shadersLoaded).toBe(true));
        }
    }

    it("restores the texture from its url when the texture is not serialized", async () => {
        const manager = new SpriteManager("players", "textures/player.png", 10, 64, scene);

        const serialized = manager.serialize();
        expect(serialized.texture).toBeUndefined();
        expect(serialized.textureUrl).toBe("textures/player.png");

        const parsed = SpriteManager.Parse(serialized, scene, "https://example.com/");

        expect(parsed.texture).toBeInstanceOf(Texture);
        expect(parsed.texture.name).toBe("https://example.com/textures/player.png");
        expect(parsed.texture.invertY).toBe(false);

        await WaitForShadersAsync(manager, parsed);
    });

    it.each(["https://assets.example.com/player.png", "data:image/png;base64,iVBORw0KGgo=", "blob:https://example.com/0b9c1f0e-5a7d-4c55-9a53-6f6f4f1d2c3b"])(
        "does not add the root url to %s",
        async (textureUrl) => {
            const manager = new SpriteManager("players", textureUrl, 10, 64, scene);

            const parsed = SpriteManager.Parse(manager.serialize(), scene, "https://example.com/");

            expect(parsed.texture.name).toBe(textureUrl);
            expect((parsed.texture as Texture).url).toBe(textureUrl);

            await WaitForShadersAsync(manager, parsed);
        }
    );

    it("adds the root url to a relative url with an absolute url in its query", async () => {
        const manager = new SpriteManager("players", "textures/player.png?source=https://cdn.example.com/sheet.png", 10, 64, scene);

        const parsed = SpriteManager.Parse(manager.serialize(), scene, "https://example.com/");

        expect(parsed.texture.name).toBe("https://example.com/textures/player.png?source=https://cdn.example.com/sheet.png");

        await WaitForShadersAsync(manager, parsed);
    });

    it("converts a texture url that is not a string", async () => {
        const manager = new SpriteManager("players", "textures/player.png", 10, 64, scene);

        const parsed = SpriteManager.Parse({ ...manager.serialize(), textureUrl: 42 }, scene, "https://example.com/");

        expect(parsed.texture.name).toBe("https://example.com/42");

        await WaitForShadersAsync(manager, parsed);
    });

    it("restores the texture when the texture is serialized", async () => {
        const manager = new SpriteManager("players", "textures/player.png", 10, 64, scene);

        const parsed = SpriteManager.Parse(manager.serialize(true), scene, "");

        expect(parsed.texture).toBeInstanceOf(Texture);
        expect(parsed.texture.name).toBe("textures/player.png");

        await WaitForShadersAsync(manager, parsed);
    });
});
