import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PlaneDragGizmo } from "core/Gizmos/planeDragGizmo";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";

describe("PlaneDragGizmo snapping", () => {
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

    const drag = (gizmo: PlaneDragGizmo, x: number) => {
        const delta = new Vector3(x, 0, 0);
        gizmo.dragBehavior.onDragObservable.notifyObservers({
            delta,
            dragPlanePoint: Vector3.Zero(),
            dragPlaneNormal: new Vector3(0, 0, 1),
            dragDistance: x,
            pointerId: 0,
            pointerInfo: null,
        });
    };

    it("notifies onSnapObservable only for moves that cross a snap step", () => {
        const layer = new UtilityLayerRenderer(scene);
        const gizmo = new PlaneDragGizmo(new Vector3(0, 0, 1), undefined, layer);
        const box = CreateBox("box", {}, scene);
        gizmo.attachedNode = box;
        gizmo.snapDistance = 1;
        const snaps: number[] = [];
        gizmo.onSnapObservable.add((event) => snaps.push(event.snapDistance));

        // 0.4 and 0.8 stay under the step, 1.2 crosses it once
        drag(gizmo, 0.4);
        drag(gizmo, 0.4);
        expect(snaps).toEqual([]);
        drag(gizmo, 0.4);
        expect(snaps).toEqual([1]);
        expect(box.getWorldMatrix().getTranslation().x).toBeCloseTo(1, 6);

        gizmo.dispose();
        layer.dispose();
    });
});
