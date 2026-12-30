import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { GizmoCoordinatesMode } from "core/Gizmos/gizmo";
import { PositionGizmo } from "core/Gizmos/positionGizmo";
import { Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";

describe("Gizmo coordinates mode", () => {
    let engine: Engine;
    let scene: Scene;
    let layer: UtilityLayerRenderer;
    let gizmo: PositionGizmo;
    let box: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(1, 2, -10), scene);
        box = CreateBox("box", {}, scene);
        layer = new UtilityLayerRenderer(scene);
        gizmo = new PositionGizmo(layer);
        gizmo.attachedMesh = box;
    });

    afterEach(() => {
        gizmo.dispose();
        layer.dispose();
        scene.dispose();
        engine.dispose();
    });

    // Gets the directions of the arrows, from the center of the gizmo to the center of their meshes
    const getArrows = () => {
        scene.render();
        return [gizmo.xGizmo, gizmo.yGizmo, gizmo.zGizmo].map((axisGizmo) => {
            const root = axisGizmo._rootMesh;
            const arrow = root.getChildMeshes(false).find((mesh: AbstractMesh) => mesh.getTotalVertices() > 0)!;
            arrow.computeWorldMatrix(true);
            arrow.refreshBoundingInfo({});
            const direction = arrow.getBoundingInfo().boundingBox.centerWorld.subtract(root.getAbsolutePosition()).normalize();
            return direction.asArray().map((value) => Math.round(value) + 0);
        });
    };

    const mirrorLikeGLTF = () => {
        // The root node of the glTF files that are loaded in a left-handed scene
        const root = new TransformNode("__root__", scene);
        root.rotation.y = Math.PI;
        root.scaling.z = -1;
        box.parent = root;
    };

    it.each([
        { name: "a mesh without scaling", transform: () => {} },
        { name: "a mirrored mesh", transform: () => box.scaling.set(-1, 1, 1) },
        { name: "a mesh with the three axes mirrored", transform: () => box.scaling.set(-1, -1, -1) },
        { name: "a glTF mesh", transform: mirrorLikeGLTF },
    ])("shows the axes of the world for $name in world mode", ({ transform }) => {
        transform();
        gizmo.coordinatesMode = GizmoCoordinatesMode.World;

        expect(getArrows()).toEqual([
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
        ]);
    });

    it("shows the axes of the mesh in local mode", () => {
        mirrorLikeGLTF();
        gizmo.coordinatesMode = GizmoCoordinatesMode.Local;

        expect(getArrows()).toEqual([
            [-1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
        ]);
    });
});
