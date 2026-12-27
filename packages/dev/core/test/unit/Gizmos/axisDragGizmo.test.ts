import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { AxisDragGizmo } from "core/Gizmos/axisDragGizmo";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";

describe("AxisDragGizmo snapping", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        engine.dispose();
    });

    const drag = (gizmo: AxisDragGizmo, x: number) => {
        gizmo.dragBehavior.onDragObservable.notifyObservers({
            delta: new Vector3(x, 0, 0),
            dragPlanePoint: Vector3.Zero(),
            dragPlaneNormal: new Vector3(0, 0, 1),
            dragDistance: x,
            pointerId: 0,
            pointerInfo: null,
        });
    };

    const setup = () => {
        const layer = new UtilityLayerRenderer(scene);
        const gizmo = new AxisDragGizmo(new Vector3(1, 0, 0), undefined, layer);
        const box = CreateBox("box", {}, scene);
        gizmo.attachedNode = box;
        gizmo.snapDistance = 1;
        const snaps: number[] = [];
        gizmo.onSnapObservable.add((event) => snaps.push(event.snapDistance));
        return { layer, gizmo, box, snaps };
    };

    it("reports the snapped distance when the drag ends on an exact multiple of the step", () => {
        const { layer, gizmo, box, snaps } = setup();

        // 0.8 + 1.2 is exactly 2, so the remainder after snapping is 0
        drag(gizmo, 0.8);
        drag(gizmo, 1.2);
        expect(snaps).toEqual([2]);
        expect(box.getWorldMatrix().getTranslation().x).toBeCloseTo(2, 6);

        drag(gizmo, -0.8);
        drag(gizmo, -1.2);
        expect(snaps).toEqual([2, -2]);
        expect(box.getWorldMatrix().getTranslation().x).toBeCloseTo(0, 6);

        gizmo.dispose();
        layer.dispose();
    });

    it("reports the direction of the snap when a remainder is left", () => {
        const { layer, gizmo, snaps } = setup();

        drag(gizmo, 1.5);
        drag(gizmo, -3);
        expect(snaps).toEqual([1, -2]);

        gizmo.dispose();
        layer.dispose();
    });
});
