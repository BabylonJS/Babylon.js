import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { CreateSphere } from "core/Meshes/Builders/sphereBuilder";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

// The eyes of a rig rendered one after the other (WebXR without multiview, stereo rig modes) select the level of detail of a mesh from the
// rig's camera, at the head: near the distance of a level, the eyes straddle it, and selecting from each eye would show one level in an
// eye and the other level in the other eye.
describe("Level of detail with a stereo rig", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 128, renderHeight: 64, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // A rig at the head, eyes 64 mm apart side by side in the canvas, and a mesh 10 m to the right whose level changes at 10 m: the left
    // eye is beyond the distance, the right eye within it, the head exactly between them (beyond)
    function CreateScene(): { head: FreeCamera; eyes: TargetCamera[]; mesh: Mesh; low: Mesh } {
        const head = new FreeCamera("head", Vector3.Zero(), scene);
        head.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        const eyes = [-1, 1].map((side, index) => {
            const eye = new TargetCamera(`eye${index}`, new Vector3(side * 0.032, 0, 0), scene);
            eye.isRigCamera = true;
            eye.rigParent = head;
            eye.viewport = new Viewport(index * 0.5, 0, 0.5, 1);
            return eye;
        });
        head._rigCameras = eyes;
        scene.activeCamera = head;

        const mesh = CreateSphere("mesh", { diameter: 1 }, scene);
        mesh.position.set(10, 0, 0.0001);
        const low = CreateBox("low", { size: 1 }, scene);
        mesh.addLODLevel(10, low);
        return { head, eyes, mesh, low };
    }

    function Selected(mesh: AbstractMesh, camera: Camera): AbstractMesh | null | undefined {
        return mesh._internalAbstractMeshDataInfo._currentLOD.get(camera)?.[0];
    }

    it("shows the same level in both eyes, from the head, kept per eye", () => {
        const { eyes, mesh, low } = CreateScene();
        // the eyes straddle the distance of the level
        mesh.computeWorldMatrix(true);
        eyes.forEach((eye) => eye.getViewMatrix());
        expect(mesh.getLOD(eyes[0])).toBe(low);
        expect(mesh.getLOD(eyes[1])).toBe(mesh);

        scene.render();
        expect(Selected(mesh, eyes[0])).toBe(low);
        expect(Selected(mesh, eyes[1])).toBe(low);
    });

    it("follows the head in the frame it moves", () => {
        const { head, eyes, mesh, low } = CreateScene();
        scene.render();
        expect(Selected(mesh, eyes[1])).toBe(low);

        // the head (and the eyes with it, as WebXR sets them from the pose of the frame) moves closer before the frame renders
        head.position.x = 0.1;
        for (const eye of eyes) {
            eye.position.x += 0.1;
        }
        scene.render();
        expect(Selected(mesh, eyes[0])).toBe(mesh);
        expect(Selected(mesh, eyes[1])).toBe(mesh);
    });

    it("gives the custom selector the camera rendering the mesh, which can select from the rig's camera", () => {
        const { head, eyes, mesh, low } = CreateScene();
        // a texture rendering the view of each eye (a render target of the rig's camera renders for each eye)
        const target = new RenderTargetTexture("target", 64, scene);
        target.renderList = [mesh];
        head.customRenderTargets.push(target);
        const texturePasses: Camera[] = [];
        target.onBeforeRenderObservable.add(() => texturePasses.push(scene.activeCamera!));
        // a selector keyed by the identity of the eye: the scene and the texture, for each eye
        const selector = vi.fn((candidate: AbstractMesh, camera: Camera) => (camera === eyes[0] ? low : candidate));
        scene.customLODSelector = selector;
        scene.render();
        const cameras = selector.mock.calls.filter((call) => call[0] === mesh).map((call) => call[1]);
        expect(texturePasses).toEqual(eyes);
        expect(new Set(cameras)).toEqual(new Set(eyes));
        expect(Selected(mesh, eyes[0])).toBe(low);
        expect(Selected(mesh, eyes[1])).toBe(mesh);

        // a selector opting into the level of the rig's camera
        scene.customLODSelector = (candidate, camera) => candidate.getLOD(camera.rigParent ?? camera);
        scene.render();
        expect(Selected(mesh, eyes[0])).toBe(low);
        expect(Selected(mesh, eyes[1])).toBe(low);
        expect(eyes.every((eye) => eye.rigParent === head)).toBe(true);
        target.dispose();
    });

    it("selects from the rig's camera in a render target texture rendering the view of an eye", () => {
        const { head, eyes, mesh, low } = CreateScene();
        const target = new RenderTargetTexture("target", 64, scene);
        target.renderList = [mesh];
        scene.customRenderTargets.push(target);
        const getLOD = vi.spyOn(mesh, "getLOD");
        scene.render();
        // the scene and the texture, for each eye
        expect(getLOD.mock.calls.every((call) => call[0] === head)).toBe(true);
        expect(Selected(mesh, eyes[1])).toBe(low);
        target.dispose();
    });

    it("selects from the camera itself without a rig", () => {
        const camera = new FreeCamera("camera", new Vector3(0.032, 0, 0), scene);
        scene.activeCamera = camera;
        const mesh = CreateSphere("mesh", { diameter: 1 }, scene);
        mesh.position.set(10, 0, 0.0001);
        const low = CreateBox("low", { size: 1 }, scene);
        mesh.addLODLevel(10, low);
        scene.render();
        expect(Selected(mesh, camera)).toBe(mesh);
    });
});
