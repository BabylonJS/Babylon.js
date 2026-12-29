/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionManager } from "core/Actions/actionManager";
import { ExecuteCodeAction } from "core/Actions/directActions";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import "core/Shaders/sprites.fragment";
import "core/Shaders/sprites.vertex";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
import "core/Sprites/spriteSceneComponent";

describe("InputManager with an OffscreenCanvas", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        // Like an OffscreenCanvas, it receives events but is not a DOM element: it has no style
        vi.spyOn(engine, "getInputElement").mockReturnValue(new EventTarget() as HTMLElement);
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("disposes a scene, which attaches its input to the canvas when it is created", () => {
        scene.dispose();

        expect(scene.isDisposed).toBe(true);
        expect(engine.scenes).not.toContain(scene);
    });

    it("runs the pointer triggers of a mesh when the pointer moves over it and leaves it", () => {
        const mesh = CreateBox("box", {}, scene);
        mesh.actionManager = new ActionManager(scene);
        const onOver = vi.fn();
        const onOut = vi.fn();
        mesh.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, onOver));
        mesh.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, onOut));
        const onMesh = new PickingInfo();
        onMesh.hit = true;
        onMesh.pickedMesh = mesh;

        scene.simulatePointerMove(onMesh);
        scene.simulatePointerMove(new PickingInfo());

        expect(onOver).toHaveBeenCalledTimes(1);
        expect(onOut).toHaveBeenCalledTimes(1);
    });

    it("runs the pointer triggers of a sprite when the pointer moves over it", () => {
        const sprite = new Sprite("sprite", new SpriteManager("sprites", "", 1, 64, scene));
        sprite.actionManager = new ActionManager(scene);
        const onOver = vi.fn();
        sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, onOver));
        const onSprite = new PickingInfo();
        onSprite.hit = true;
        onSprite.pickedSprite = sprite;
        vi.spyOn(scene, "pickSprite").mockReturnValue(onSprite);
        scene.render(); // registers the sprites in the pointer events

        scene.simulatePointerMove(new PickingInfo());

        expect(onOver).toHaveBeenCalledTimes(1);
    });
});
