import { describe, it, expect, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import "core/Materials/standardMaterial";
import "core/Rendering/boundingBoxRenderer";

describe("BoundingBoxRenderer with instances", () => {
    it("resets the instance attributes after drawing the boxes", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        const box = MeshBuilder.CreateBox("box", {}, scene);
        box.showBoundingBox = true;
        const renderer = scene.getBoundingBoxRenderer();
        renderer.useInstances = true;
        await renderer.whenReadyAsync();
        await scene.whenReadyAsync();

        const draw = vi.spyOn(engine, "drawElementsType");
        const unbindInstanceAttributes = vi.spyOn(engine, "unbindInstanceAttributes");
        scene.render();

        // The boxes are the only instanced draws of the frame: the back lines, then the front lines
        const boxesDrawOrders = draw.mock.calls.flatMap((args, i) => (args[3] ? [draw.mock.invocationCallOrder[i]] : []));
        expect(boxesDrawOrders.length).toBe(2);
        const lastBoxesDrawOrder = boxesDrawOrders[1];
        // The world0..3 attributes have a divisor of 1: a later draw without instances using the same locations would read a single matrix
        expect(unbindInstanceAttributes.mock.invocationCallOrder.some((order) => order > lastBoxesDrawOrder)).toBe(true);

        scene.dispose();
        engine.dispose();
    });
});
