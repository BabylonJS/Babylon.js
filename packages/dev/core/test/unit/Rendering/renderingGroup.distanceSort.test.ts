import { expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { RenderingGroup } from "core/Rendering/renderingGroup";
import { Scene } from "core/scene";

it.each([
    { queue: "opaque", mode: Material.MATERIAL_OPAQUE, compare: RenderingGroup.frontToBackSortCompare, first: ["left", "right"] },
    { queue: "alpha test", mode: Material.MATERIAL_ALPHATEST, compare: RenderingGroup.backToFrontSortCompare, first: ["right", "left"] },
    { queue: "opaque with alpha-index ordering", mode: Material.MATERIAL_OPAQUE, compare: RenderingGroup.defaultTransparentSortCompare, first: ["right", "left"] },
])("sorts the $queue queue from the current camera on each render", ({ mode, compare, first }) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
        const group = new RenderingGroup(0, scene, compare, compare);
        const material = new StandardMaterial("material", scene);
        material.transparencyMode = mode;
        const order: string[] = [];
        for (const [name, x] of [
            ["right", 3],
            ["left", -3],
        ] as const) {
            const mesh = CreateBox(name, {}, scene);
            mesh.material = material;
            mesh.position.x = x;
            mesh.computeWorldMatrix(true);
            const sub = mesh.subMeshes[0];
            vi.spyOn(sub, "render").mockImplementation(() => {
                order.push(name);
                return sub;
            });
            group.dispatch(sub);
        }
        for (const x of [-5, 5]) {
            const camera = new FreeCamera("eye", new Vector3(x, 0, 0), scene);
            scene.activeCamera = camera;
            camera.getViewMatrix(true);
            order.length = 0;
            group.render(null, false, false, null);
            expect(order).toEqual(x < 0 ? first : [...first].reverse());
        }
        if (compare === RenderingGroup.defaultTransparentSortCompare) {
            scene.getMeshByName("left")!.alphaIndex = 1;
            scene.getMeshByName("right")!.alphaIndex = 0;
            order.length = 0;
            group.render(null, false, false, null);
            expect(order).toEqual(["right", "left"]);
        }
    } finally {
        scene.dispose();
        engine.dispose();
    }
});

it("does not read distances for the default opaque material order", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
        const group = new RenderingGroup(0, scene);
        const mesh = CreateBox("opaque", {}, scene);
        mesh.material = new StandardMaterial("material", scene);
        const sub = mesh.subMeshes[0];
        vi.spyOn(sub, "render").mockReturnValue(sub);
        const bounds = vi.spyOn(sub, "getBoundingInfo");
        group.dispatch(sub);
        group.render(null, false, false, null);
        expect(bounds).not.toHaveBeenCalled();
    } finally {
        scene.dispose();
        engine.dispose();
    }
});
