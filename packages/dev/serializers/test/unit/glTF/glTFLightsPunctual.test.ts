import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "core/Animations/animatable";
import { Animation } from "core/Animations/animation";
import { AnimationGroup } from "core/Animations/animationGroup";
import { SineEase } from "core/Animations/easing";
import { DirectionalLight } from "core/Lights/directionalLight";
import { PointLight } from "core/Lights/pointLight";
import { SpotLight } from "core/Lights/spotLight";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { type Scene } from "core/scene";
import { CreateTestScene, ExportGltfWithBinaryAsync, ImportGltfAsync, ToDataUri, type GltfJson } from "./glTFTestUtils";

type PunctualLight = DirectionalLight | PointLight | SpotLight;

const LightFactories: Record<string, (position: Vector3, direction: Vector3, scene: Scene) => PunctualLight> = {
    point: (position, _direction, scene) => new PointLight("light", position, scene),
    spot: (position, direction, scene) => new SpotLight("light", position, direction, 1, 1, scene),
    directional: (position, direction, scene) => {
        const light = new DirectionalLight("light", direction, scene);
        light.position = position;
        return light;
    },
};
const LightKinds = Object.keys(LightFactories);
const Forward = new Vector3(0, 0, -1);
const Tilted = new Vector3(1, -2, 3).normalize();

/** Gets the world position of the corners of the parent, and the world position and direction of the light. */
function GetPlacement(scene: Scene): number[] {
    const box = scene.getMeshByName("parent")!;
    const light = scene.lights[0] as PunctualLight;
    const boxWorld = box.computeWorldMatrix(true);
    const lightWorld = light.parent!.computeWorldMatrix(true);

    const placement = Vector3.TransformCoordinates(light.position, lightWorld).asArray();
    if (!(light instanceof PointLight)) {
        placement.push(...Vector3.TransformNormal(light.direction, lightWorld).normalize().asArray());
    }
    const corners = Array.from(box.getVerticesData("position")!);
    for (let i = 0; i < corners.length; i += 3) {
        placement.push(...Vector3.TransformCoordinates(Vector3.FromArray(corners, i), boxWorld).asArray());
    }
    return placement;
}

function ExpectSamePlacement(actual: number[], expected: number[], message?: string): void {
    expect(actual).toHaveLength(expected.length);
    const difference = Math.max(...actual.map((value, index) => Math.abs(value - expected[index])));
    expect(difference, message).toBeLessThan(4e-6);
}

/** Exports the scene to a document that can be imported again. */
async function ExportAsync(scene: Scene): Promise<GltfJson> {
    const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);
    gltf.buffers = [{ byteLength: bin.byteLength, uri: ToDataUri(new Uint8Array(bin)) }];
    return gltf;
}

function GetNode(gltf: GltfJson, name: string) {
    return gltf.nodes.find((node) => node.name === name)!;
}

function CreateAnimation(property: string, type: number, from: unknown, to: unknown): Animation {
    const animation = new Animation("animation", property, 30, type);
    animation.setKeys([
        { frame: 0, value: from },
        { frame: 30, value: to },
    ]);
    return animation;
}

describe.each([
    { handedness: "left-handed", useRightHandedSystem: false },
    { handedness: "right-handed", useRightHandedSystem: true },
])("glTF exporter - punctual lights that are only children ($handedness)", ({ useRightHandedSystem }) => {
    let testScene: ReturnType<typeof CreateTestScene>;
    let scene: Scene;
    let parent: TransformNode;

    beforeEach(() => {
        testScene = CreateTestScene();
        scene = testScene.scene;
        scene.useRightHandedSystem = useRightHandedSystem;
        // A light is not merged into the first node of the file.
        CreateGround("ground", {}, scene);
        parent = CreateBox("parent", {}, scene);
        parent.position.set(3, 1, 2);
        parent.rotation.set(0.2, 0.7, 0.1);
    });

    afterEach(() => {
        testScene.dispose();
    });

    /** Imports a glTF document into a new scene. */
    async function WithImportedAsync<T>(gltf: GltfJson, callback: (scene: Scene) => T | Promise<T>): Promise<T> {
        const imported = CreateTestScene();
        try {
            imported.scene.useRightHandedSystem = useRightHandedSystem;
            await ImportGltfAsync(imported.scene, gltf);
            return await callback(imported.scene);
        } finally {
            imported.dispose();
        }
    }

    function GoToEnd(imported: Scene): void {
        const [group] = imported.animationGroups;
        group.start();
        group.pause();
        group.goToFrame(group.to);
    }

    describe.each([
        { placement: "at the origin of the parent", position: Vector3.Zero(), direction: Forward, nodeCount: 2 },
        { placement: "moved", position: new Vector3(0, 2, 1), direction: Forward, nodeCount: 3 },
        { placement: "moved and turned", position: new Vector3(0, 2, 1), direction: Tilted, nodeCount: 3 },
    ])("$placement", ({ position, direction, nodeCount }) => {
        it.each(LightKinds)("keeps the parent and a %s light in place over repeated round trips", async (kind) => {
            LightFactories[kind](position.clone(), direction, scene).parent = parent;
            const expected = GetPlacement(scene);

            let gltf = await ExportAsync(scene);
            for (let i = 0; i < 3; i++) {
                expect(gltf.nodes).toHaveLength(nodeCount);
                gltf = await WithImportedAsync(gltf, async (imported) => {
                    ExpectSamePlacement(GetPlacement(imported), expected);
                    return await ExportAsync(imported);
                });
            }
        });
    });

    it.each(["spot", "directional"])("keeps a small turn of a %s light", async (kind) => {
        const angle = 18e-6;
        LightFactories[kind](Vector3.Zero(), new Vector3(Math.sin(angle), 0, -Math.cos(angle)), scene).parent = parent;

        const gltf = await ExportAsync(scene);

        expect(Math.abs(GetNode(gltf, "light").rotation![1])).toBeCloseTo(angle / 2, 9);
    });

    it.each(LightKinds)("does not export the node that the loader adds for a %s light", async (kind) => {
        LightFactories[kind](new Vector3(0, 2, 1), Tilted, scene).parent = parent;

        const gltf = await ExportAsync(scene);
        const exportedAgain = await WithImportedAsync(gltf, ExportAsync);

        expect(gltf.nodes.map((node) => node.name)).toEqual(["ground", "parent", "light"]);
        expect(exportedAgain.nodes.map((node) => node.name)).toEqual(["ground", "parent", "light"]);
    });

    it.each(LightKinds)("ignores position animations without keys on a %s light", async (kind) => {
        const light = LightFactories[kind](Vector3.Zero(), Forward, scene);
        light.parent = parent;
        const expected = await ExportAsync(scene);
        expect(expected.nodes).toHaveLength(2);

        // The keys are undefined until they are set.
        const createAnimation = () => Animation.CreateAnimation("position", Animation.ANIMATIONTYPE_VECTOR3, 30, new SineEase());
        light.animations = [createAnimation()];
        expect(await ExportAsync(scene)).toEqual(expected);

        light.animations[0].setKeys([]);
        expect(await ExportAsync(scene)).toEqual(expected);

        light.animations = [];
        const animation = CreateAnimation("position", Animation.ANIMATIONTYPE_VECTOR3, Vector3.Zero(), Vector3.One());
        new AnimationGroup("group", scene).addTargetedAnimation(animation, light);
        animation.setKeys([]);
        expect(await ExportAsync(scene)).toEqual(expected);
    });

    it.each(LightKinds)("exports a moved %s light with a position animation without keys", async (kind) => {
        const light = LightFactories[kind](new Vector3(0, 2, 1), Forward, scene);
        light.parent = parent;
        const expected = await ExportAsync(scene);

        light.animations = [new Animation("animation", "position", 30, Animation.ANIMATIONTYPE_VECTOR3)];

        expect(await ExportAsync(scene)).toEqual(expected);
    });

    it.each(LightKinds)("keeps a %s light in orbit around an animated parent", async (kind) => {
        LightFactories[kind](new Vector3(3, 0, 0), Forward, scene).parent = parent;
        parent.rotationQuaternion = Quaternion.Identity();
        const quarterTurn = Quaternion.RotationAxis(Vector3.Up(), Math.PI / 2);
        new AnimationGroup("group", scene).addTargetedAnimation(
            CreateAnimation("rotationQuaternion", Animation.ANIMATIONTYPE_QUATERNION, Quaternion.Identity(), quarterTurn),
            parent
        );

        const gltf = await ExportAsync(scene);

        expect(gltf.nodes).toHaveLength(3);
        parent.rotationQuaternion = quarterTurn;
        await WithImportedAsync(gltf, (imported) => {
            GoToEnd(imported);
            ExpectSamePlacement(GetPlacement(imported), GetPlacement(scene));
        });
    });

    it.each(LightKinds)("keeps the parent and a %s light in place after any sequence of changes", async (kind) => {
        let seed = 1;
        const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
        const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
        const randomVector = () => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5);
        const size = () => pick([3e-5, 1]);

        const light = LightFactories[kind](Vector3.Zero(), Forward, scene);
        light.parent = parent;
        const turnLight = (direction: Vector3) => light instanceof PointLight || (light.direction = direction.normalize());

        const changes: Record<string, () => void> = {
            "move parent": () => (parent.position = randomVector().scale(8)),
            "turn parent": () => (parent.rotation = randomVector().scale(6)),
            "reset parent": () => parent.position.setAll(0) && parent.rotation.setAll(0),
            "move light": () => (light.position = randomVector().scale(size())),
            "light to origin": () => light.position.setAll(0),
            "turn light": () => turnLight(Forward.add(randomVector().scale(size()))),
            "light forward": () => turnLight(Forward.clone()),
        };
        // Each of them moves the light, and returns the end position.
        const animations: Record<string, (end: Vector3) => Vector3> = {
            none: () => light.position,
            "own animation": (end) => {
                light.animations = [CreateAnimation("position", Animation.ANIMATIONTYPE_VECTOR3, light.position.clone(), end)];
                return end;
            },
            "group animation": (end) => {
                const animation = CreateAnimation("position", Animation.ANIMATIONTYPE_VECTOR3, light.position.clone(), end);
                // The exporter does not convert the animations of an array to right-handed.
                new AnimationGroup("group", scene).addTargetedAnimation(animation, useRightHandedSystem && random() < 0.5 ? [light] : light);
                return end;
            },
            "component animation": (end) => {
                new AnimationGroup("group", scene).addTargetedAnimation(CreateAnimation("position.y", Animation.ANIMATIONTYPE_FLOAT, light.position.y, end.y), light);
                return new Vector3(light.position.x, end.y, light.position.z);
            },
        };

        for (let step = 0; step < 100; step++) {
            const change = pick(Object.keys(changes));
            const animation = pick(Object.keys(animations));
            changes[change]();
            const start = light.position;
            const end = animations[animation](randomVector().scale(4));
            const message = `step ${step}: ${change}, ${animation}`;

            const gltf = await ExportAsync(scene);
            const { gltf: withoutLight } = await ExportGltfWithBinaryAsync(scene, { shouldExportNode: (node) => node !== light });
            const { translation, rotation, scale } = GetNode(withoutLight, "parent");
            expect(GetNode(gltf, "parent"), message).toEqual(expect.objectContaining(JSON.parse(JSON.stringify({ translation, rotation, scale }))));

            await WithImportedAsync(gltf, (imported) => {
                ExpectSamePlacement(GetPlacement(imported), GetPlacement(scene), message);
                if (animation !== "none") {
                    GoToEnd(imported);
                    light.position = end;
                    ExpectSamePlacement(GetPlacement(imported), GetPlacement(scene), message);
                    light.position = start;
                }
            });
            light.animations = [];
            scene.animationGroups.slice().forEach((group) => group.dispose());
        }
    });
});
