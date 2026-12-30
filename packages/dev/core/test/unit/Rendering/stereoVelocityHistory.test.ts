import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bone } from "core/Bones/bone";
import { Skeleton } from "core/Bones/skeleton";
import { VertexBuffer } from "core/Buffers/buffer";
import { type DataBuffer } from "core/Buffers/dataBuffer";
import { type Camera } from "core/Cameras/camera";
import { GetEyeIndex } from "core/Cameras/cameraEyes.functions";
import { FreeCamera } from "core/Cameras/freeCamera";
import "core/Engines/Extensions/engine.multiRender";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphRenderContext } from "core/FrameGraph/frameGraphRenderContext";
import { FrameGraphGeometryRendererTask } from "core/FrameGraph/Tasks/Rendering/geometryRendererTask";
import { Effect } from "core/Materials/effect";
import { MaterialHelperGeometryRendering } from "core/Materials/materialHelper.geometryrendering";
import { BindBonesParameters } from "core/Materials/materialHelper.functions";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { PrePassConfiguration } from "core/Materials/prePassConfiguration";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type IMatrixLike } from "core/Maths/math.like";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type InstancedMesh } from "core/Meshes/instancedMesh";
import { type Mesh } from "core/Meshes/mesh";
import { type SubMesh } from "core/Meshes/subMesh";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";
import { SmartArray } from "core/Misc/smartArray";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import { MotionBlurPostProcess } from "core/PostProcesses/motionBlurPostProcess";
import "core/Rendering/geometryBufferRendererSceneComponent";
import "core/Rendering/prePassRendererSceneComponent";
import { Scene } from "core/scene";
import { type FloatArray } from "core/types";
import "core/Shaders/default.fragment";
import "core/Shaders/default.vertex";
import "core/Shaders/geometry.fragment";
import "core/Shaders/geometry.vertex";
import "core/Shaders/pbr.fragment";
import "core/Shaders/pbr.vertex";
import { CreateOffAxisStereoCamera } from "../PostProcesses/helpers/stereoCameras";

// The velocity of a fragment is the difference of its position in the current frame (the current world matrix and view-projection) and in
// the previous frame (the previous ones). The eyes of a stereo or XR camera render one after the other in a frame, each with its own
// view-projection: what keeps the previous matrices of a mesh must keep them per eye. Kept per mesh only, the right eye reads the left
// eye's matrices of the same frame as its previous ones (and the next frame's left eye reads the right eye's): static geometry then moves
// by the offset between the eyes, and the motion of a moving mesh is lost, which breaks object based motion blur and the reprojection of
// IBL shadows in stereo and XR. Each holder of previous matrices is driven here as the scene drives it: each eye in turn, with its matrices,
// and compared with the view of the same eye rendered alone by a camera that is not an eye (a single view, which the holders handled before).

// a point of the mesh, and its position on the screen of an eye for a world matrix and a view-projection
const Point = new Vector3(0.3, 0.2, 0.1);
function ScreenPosition(world: number[], viewProjection: number[]): number[] {
    const transform = Matrix.FromArray(world).multiply(Matrix.FromArray(viewProjection));
    const position = Vector3.TransformCoordinates(Point, transform);
    return [position.x, position.y];
}

// what a draw bound: the previous matrices given to the shader, and the current ones
type Bound = { previousWorld: number[]; previousViewProjection: number[]; previousBones?: number[]; world: number[]; viewProjection: number[]; bones: number[] };

function Velocity(bound: Bound): number[] {
    const current = ScreenPosition(bound.world, bound.viewProjection);
    const previous = ScreenPosition(bound.previousWorld, bound.previousViewProjection);
    return [current[0] - previous[0], current[1] - previous[1]];
}

type Motion = "static" | "the mesh moves" | "the camera moves";
const Motions: Motion[] = ["static", "the mesh moves", "the camera moves"];
const Frames = 4;
const EyeNames = ["stereo_L", "stereo_R"];

describe("Velocity history of the eyes of a stereo or XR camera", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: Mesh;
    let bones: Float32Array;
    // what the current draw binds
    let bound: Partial<Bound> = {};

    const record = (name: string, value: Matrix | Float32Array) => {
        if (name === "previousWorld" || name === "previousViewProjection") {
            bound[name] = Array.from((value as Matrix).asArray());
        } else if (name === "mPreviousBones") {
            bound.previousBones = Array.from(value as Float32Array);
        }
    };

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 256, renderHeight: 128, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        engine.getCaps().maxDrawBuffers = 8;
        engine.getCaps().drawBuffersExtension = true;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from(
                    { length: (options.textureCount ?? 1) + (options.generateDepthTexture ? 1 : 0) },
                    () => new InternalTexture(engine, InternalTextureSource.MultiRenderTarget)
                )
            );
            return target;
        });
        const setMatrix = Effect.prototype.setMatrix;
        vi.spyOn(Effect.prototype, "setMatrix").mockImplementation(function (this: Effect, name: string, matrix: IMatrixLike) {
            record(name, matrix as Matrix);
            return setMatrix.call(this, name, matrix);
        });
        const setMatrices = Effect.prototype.setMatrices;
        vi.spyOn(Effect.prototype, "setMatrices").mockImplementation(function (this: Effect, name: string, matrices: number[] | Float32Array) {
            record(name, matrices as Float32Array);
            return setMatrices.call(this, name, matrices);
        });

        scene = new Scene(engine);
        mesh = CreateBox("box", {}, scene);
        mesh.material = new StandardMaterial("material", scene);
        // a skinned mesh whose bones move with it, read by the shaders from uniforms
        mesh.skeleton = new Skeleton("skeleton", "skeleton", scene);
        mesh.skeleton.useTextureToStoreBoneMatrices = false;
        new Bone("root", mesh.skeleton);
        mesh.numBoneInfluencers = 1;
        const indices = new Float32Array(mesh.getTotalVertices() * 4);
        const weights = new Float32Array(indices.length);
        for (let i = 0; i < weights.length; i += 4) {
            weights[i] = 1;
        }
        mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, indices);
        mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
        bones = new Float32Array(16);
        Matrix.Identity().copyToArray(bones);
        vi.spyOn(mesh.skeleton, "getTransformMatrices").mockImplementation(() => bones);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    // Renders the frames: the eyes of a stereo camera in turn, or the view of one eye rendered by a camera that is not an eye (the
    // reference: what the eye gets alone). The head (and its eyes) moves, or the mesh (and its bones) moves, or nothing moves.
    function drive(motion: Motion, views: "eyes" | number, draw: () => void): Map<string, Bound[]> {
        const { camera, left, right } = CreateOffAxisStereoCamera(scene);
        const eyes = [left, right];
        const alone = new FreeCamera("alone", Vector3.Zero(), scene);
        const draws = new Map<string, Bound[]>(EyeNames.map((name) => [name, []]));
        for (let frame = 0; frame < Frames; frame++) {
            if (motion === "the camera moves") {
                camera.position.x = frame * 0.1;
            }
            if (motion === "the mesh moves") {
                mesh.position.x = frame * 0.1;
                Matrix.Translation(frame * 0.05, 0, 0).copyToArray(bones);
            }
            // the eyes follow the head
            camera.update();
            mesh.computeWorldMatrix(true);
            engine.beginFrame();
            for (let index = 0; index < eyes.length; index++) {
                if (views !== "eyes" && views !== index) {
                    continue;
                }
                const eye = eyes[index];
                scene.activeCamera = views === "eyes" ? eye : alone;
                scene.setTransformMatrix(eye.getViewMatrix(true), eye.getProjectionMatrix());
                bound = {};
                draw();
                draws.get(eye.name)!.push({
                    ...(bound as Bound),
                    world: Array.from(mesh.getWorldMatrix().asArray()),
                    viewProjection: Array.from(scene.getTransformMatrix().asArray()),
                    bones: Array.from(bones),
                });
            }
            engine.endFrame();
        }
        camera.dispose();
        alone.dispose();
        return draws;
    }

    // an effect recording what a holder binds
    const recordingEffect = (defines?: string) => {
        const effect = {
            shaderLanguage: ShaderLanguage.GLSL,
            defines,
            _bonesComputationForcedToCPU: false,
            getUniformIndex: () => -1,
            setMatrix: (name: string, matrix: Matrix) => (record(name, matrix), effect),
            setMatrices: (name: string, matrices: Float32Array) => (record(name, matrices), effect),
        };
        return effect as unknown as Effect;
    };

    // What the buffers of the instances hold on the GPU, as created and uploaded: what a draw reads
    function TrackBuffers(onUpdate?: (buffer: DataBuffer) => void): Map<DataBuffer, Float32Array> {
        const held = new Map<DataBuffer, Float32Array>();
        const create = engine.createDynamicVertexBuffer;
        vi.spyOn(engine, "createDynamicVertexBuffer").mockImplementation((data: FloatArray | number) => {
            const buffer = create.call(engine, data as FloatArray);
            // (a buffer recreated by its size after a context loss holds no defined data: zeros)
            held.set(buffer, typeof data === "number" ? new Float32Array(4096) : Float32Array.from(data));
            return buffer;
        });
        const update = engine.updateDynamicVertexBuffer;
        // (the null engine types the buffer as a WebGL buffer: it is the data buffer the engine created)
        vi.spyOn(engine, "updateDynamicVertexBuffer").mockImplementation((buffer: WebGLBuffer, data: FloatArray, byteOffset?: number, byteLength?: number) => {
            onUpdate?.(buffer as DataBuffer);
            const target = held.get(buffer as DataBuffer);
            const source = data as Float32Array;
            if (target) {
                target.set(source.subarray(0, byteLength === undefined ? source.length : byteLength / 4), (byteOffset ?? 0) / 4);
            }
            return update.call(engine, buffer, data, byteOffset, byteLength);
        });
        return held;
    }

    // the holders of previous matrices, each drawing the mesh for the view being rendered
    type Holder = { name: string; create: () => Promise<() => void> };
    const Holders: Holder[] = [
        {
            name: "the geometry buffer renderer",
            create: async () => {
                const renderer = new GeometryBufferRenderer(scene);
                renderer.enableVelocity = true;
                const subMesh = mesh.subMeshes[0];
                await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
                vi.spyOn(mesh, "_processRendering").mockImplementation(() => mesh);
                const opaque = new SmartArray<SubMesh>(1);
                const empty = new SmartArray<SubMesh>(0);
                opaque.push(subMesh);
                return () => renderer.getGBuffer().customRenderFunction(opaque, empty, empty, empty);
            },
        },
        {
            name: "the prepass configuration of a material",
            create: async () => {
                Object.defineProperty(scene, "prePassRenderer", {
                    value: { enabled: true, currentRTisSceneRT: true, getIndex: (type: number) => (type === Constants.PREPASS_VELOCITY_TEXTURE_TYPE ? 1 : -1) },
                    configurable: true,
                });
                const configuration = new PrePassConfiguration();
                const effect = recordingEffect();
                return () => {
                    configuration.bindForSubMesh(effect, scene, mesh, mesh.getWorldMatrix(), false);
                    BindBonesParameters(mesh, effect, configuration);
                };
            },
        },
        {
            name: "the geometry rendering of a frame graph",
            create: async () => {
                const renderPassId = 1000 + Math.floor(Math.random() * 1000);
                const configuration = MaterialHelperGeometryRendering.CreateConfiguration(renderPassId);
                configuration.defines["PREPASS_VELOCITY_INDEX"] = 1;
                const effect = recordingEffect();
                return () => MaterialHelperGeometryRendering.Bind(renderPassId, effect, mesh, mesh.getWorldMatrix(), mesh.material!);
            },
        },
    ];

    describe.each(Holders)("$name", (holder) => {
        it.each(Motions)("gives each eye the velocity it gets alone, from its own previous frame (%s)", async (motion) => {
            const eyes = drive(motion, "eyes", await holder.create());
            for (const [index, name] of EyeNames.entries()) {
                const reference = drive(motion, index, await holder.create()).get(name)!;
                const ofEye = eyes.get(name)!;
                expect(ofEye.length).toBe(Frames);
                for (let frame = 1; frame < Frames; frame++) {
                    const velocity = Velocity(ofEye[frame]);
                    const alone = Velocity(reference[frame]);
                    expect(velocity[0]).toBeCloseTo(alone[0], 6);
                    expect(velocity[1]).toBeCloseTo(alone[1], 6);
                    if (motion === "static") {
                        expect(Math.hypot(velocity[0], velocity[1])).toBeCloseTo(0, 6);
                    } else {
                        expect(Math.hypot(velocity[0], velocity[1])).toBeGreaterThan(1e-3);
                    }
                    // the previous frame of the eye, not the other eye's
                    for (let i = 0; i < 16; i++) {
                        expect(ofEye[frame].previousViewProjection[i]).toBeCloseTo(ofEye[frame - 1].viewProjection[i], 6);
                        expect(ofEye[frame].previousWorld[i]).toBeCloseTo(ofEye[frame - 1].world[i], 6);
                    }
                    expect(ofEye[frame].previousBones).toEqual(ofEye[frame - 1].bones);
                }
            }
        });
    });

    describe("instances", () => {
        // the previous world matrices of the instances a draw writes for the shader, after those of the mesh itself
        function driveInstances(motion: Motion, views: "eyes" | number): Map<string, { previous: number[]; current: number[] }[]> {
            scene.needsPreviousWorldMatrices = true;
            const instance = mesh.createInstance("instance") as InstancedMesh;
            instance.position.y = 1;
            const subMesh = mesh.subMeshes[0];
            const draws = new Map<string, { previous: number[]; current: number[] }[]>(EyeNames.map((name) => [name, []]));
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const alone = new FreeCamera("alone", Vector3.Zero(), scene);
            const eyes = [left, right];
            for (let frame = 0; frame < Frames; frame++) {
                if (motion === "the mesh moves") {
                    instance.position.x = frame * 0.1;
                }
                instance.computeWorldMatrix(true);
                engine.beginFrame();
                for (let index = 0; index < eyes.length; index++) {
                    if (views !== "eyes" && views !== index) {
                        continue;
                    }
                    scene.activeCamera = views === "eyes" ? eyes[index] : alone;
                    const batch = { mustReturn: false, renderSelf: { [subMesh._id]: false }, visibleInstances: { [subMesh._id]: [instance] }, hardwareInstancedRendering: {} };
                    (batch as any).parent = (mesh as any)._instanceDataStorage.dataStorageRenderPass;
                    mesh._renderWithInstances(subMesh, 0, batch as any, undefined as unknown as Effect, engine);
                    draws.get(eyes[index].name)!.push({
                        previous: Array.from(mesh.previousWorldMatrixInstancedBuffer.subarray(0, 16)),
                        current: Array.from(instance.getWorldMatrix().asArray()),
                    });
                }
                engine.endFrame();
            }
            camera.dispose();
            alone.dispose();
            instance.dispose();
            return draws;
        }

        it.each(Motions)("give each eye the previous world matrices of its own previous frame (%s)", (motion) => {
            const eyes = driveInstances(motion, "eyes");
            for (const [index, name] of EyeNames.entries()) {
                const alone = driveInstances(motion, index).get(name)!;
                const ofEye = eyes.get(name)!;
                for (let frame = 1; frame < Frames; frame++) {
                    expect(ofEye[frame].previous).toEqual(ofEye[frame - 1].current);
                    expect(ofEye[frame].previous).toEqual(alone[frame].previous);
                }
            }
        });

        // The views drawing the mesh in each frame: the two eyes, or one eye only (the other eye culls the mesh), or a single view
        type Views = { name: string; views: (left: Camera, right: Camera, alone: Camera) => Camera[] };
        const ThinInstanceViews: Views[] = [
            { name: "the two eyes", views: (left, right) => [left, right] },
            { name: "the left eye only (out of the right eye's frustum)", views: (left) => [left] },
            { name: "the right eye only (out of the left eye's frustum)", views: (_left, right) => [right] },
            { name: "a single view", views: (_left, _right, alone) => [alone] },
        ];
        // the translation of a thin instance in each frame: it moves, then stops (a second instance never moves)
        const Moves = [0, 1, 2, 2, 2, 2, 2, 2];
        const Still = 10;

        // Draws the frames of thin instances with automatic previous matrices, and records what each draw reads: the previous and current
        // translations of the instances, and the uploads of the previous matrix buffer, in the order of the draws
        function driveThinInstances(views: Views, restoreAtFrame = -1) {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            const events: { frame: number; what: "draw" | "previous upload"; eye?: string; previous?: number[]; current?: number[] }[] = [];
            const held = TrackBuffers((buffer) => {
                if (buffer === mesh._thinInstanceDataStorage.previousMatrixBuffer?.getBuffer()) {
                    events.push({ frame, what: "previous upload" });
                }
            });
            let frame = 0;
            vi.spyOn(scene, "getFrameId").mockImplementation(() => frame);
            mesh.thinInstanceAdd([Matrix.Translation(Moves[0], 0, 0), Matrix.Translation(Still, 0, 0)]);
            const storage = mesh._thinInstanceDataStorage;
            const subMesh = mesh.subMeshes[0];
            vi.spyOn(mesh, "_bind").mockImplementation(() => mesh);
            vi.spyOn(mesh, "_draw").mockImplementation(() => {
                const previous = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
                const current = held.get(storage.matrixBuffer!.getBuffer()!)!;
                events.push({ frame, what: "draw", eye: scene.activeCamera!.name, previous: [previous[12], previous[28]], current: [current[12], current[28]] });
                return mesh;
            });
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const alone = new FreeCamera("alone", Vector3.Zero(), scene);
            const effect = recordingEffect();
            const snapshots: unknown[] = [];
            for (frame = 0; frame < Moves.length; frame++) {
                if (frame > 0 && Moves[frame] !== Moves[frame - 1]) {
                    mesh.thinInstanceSetMatrixAt(0, Matrix.Translation(Moves[frame], 0, 0));
                }
                if (frame === restoreAtFrame) {
                    // the context is lost and restored between two frames: the buffers are created again
                    engine["_rebuildGraphicsResources"]();
                }
                for (const view of views.views(left, right, alone)) {
                    scene.activeCamera = view;
                    mesh._renderWithThinInstances(subMesh, 0, effect, engine);
                }
                snapshots.push(storage.previousMatrixSnapshot);
            }
            camera.dispose();
            alone.dispose();
            return { events, snapshots };
        }

        describe.each(ThinInstanceViews)("thin instances drawn by $name", (views) => {
            // A thin instance moves, then stops: each draw must read the matrices of the previous frame as the previous ones, whichever eyes
            // draw the mesh (an eye that does not draw it must not hold the history back)
            it("read the matrices of the previous frame as the previous ones, and catch up when an instance stops", () => {
                const { events } = driveThinInstances(views);
                const draws = events.filter((event) => event.what === "draw");
                expect(draws.length).toBe(Moves.length * views.views({} as Camera, {} as Camera, {} as Camera).length);
                for (const draw of draws) {
                    // the first frame has no previous frame: it reads its own matrices
                    expect(draw.previous).toEqual([Moves[Math.max(draw.frame - 1, 0)], Still]);
                    expect(draw.current).toEqual([Moves[draw.frame], Still]);
                }
            });

            // The previous matrix buffer is written before the first draw of a frame, never between two draws of a frame (WebGPU applies the
            // writes of a frame before its draws), and only when what it must hold changed: no upload on a steady frame, no allocation
            it("upload the previous matrices once per frame at most, and not at all on steady frames", () => {
                const { events, snapshots } = driveThinInstances(views);
                for (let frame = 0; frame < Moves.length; frame++) {
                    const ofFrame = events.filter((event) => event.frame === frame);
                    const firstDraw = ofFrame.findIndex((event) => event.what === "draw");
                    expect(ofFrame.slice(firstDraw).some((event) => event.what === "previous upload")).toBe(false);
                }
                const uploads = Moves.map((_, frame) => events.filter((event) => event.frame === frame && event.what === "previous upload").length);
                // the instance moves in frames 1 and 2: frames 2 and 3 give the buffer the matrices of frames 1 and 2, then nothing changes (the
                // first frame starts the history)
                expect(uploads.slice(1)).toEqual([0, 1, 1, 0, 0, 0, 0]);
                // the matrices kept for the next frame are kept in place, and released with the mesh
                expect(new Set(snapshots).size).toBe(1);
                mesh.dispose();
                expect(mesh._thinInstanceDataStorage.previousMatrixSnapshot).toBeNull();
                expect(mesh._thinInstanceDataStorage.previousMatrixHistoryBuffer).toBeNull();
            });

            // After a context loss, the buffers are created again by their size only (their data was given by parts): the thin instances, still
            // after their move, must be drawn with their matrices, and with the matrices of the previous frame as the previous ones
            it.each([2, 4])("draw static thin instances with their matrices and previous matrices after a context loss (restored at frame %i)", (restoreAtFrame) => {
                const { events } = driveThinInstances(views, restoreAtFrame);
                const draws = events.filter((event) => event.what === "draw" && event.frame >= restoreAtFrame);
                expect(draws.length).toBeGreaterThan(0);
                for (const draw of draws) {
                    expect(draw.current).toEqual([Moves[draw.frame], Still]);
                    expect(draw.previous).toEqual([Moves[draw.frame - 1], Still]);
                }
                // and nothing is uploaded again on the steady frames after
                const uploads = events.filter((event) => event.what === "previous upload" && event.frame > restoreAtFrame + 1 && event.frame > 3);
                expect(uploads).toEqual([]);
            });
        });

        // The previous matrices given by the app (thinInstanceSetBuffer("previousMatrix")) are given again to their buffer after a context loss too
        it("give thin instance buffers set by the app their matrices again after a context loss", () => {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            const held = TrackBuffers();
            const matrices = new Float32Array(32);
            const previousMatrices = new Float32Array(32);
            Matrix.Translation(3, 0, 0).copyToArray(matrices, 0);
            Matrix.Translation(Still, 0, 0).copyToArray(matrices, 16);
            Matrix.Translation(2, 0, 0).copyToArray(previousMatrices, 0);
            Matrix.Translation(Still, 0, 0).copyToArray(previousMatrices, 16);
            mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
            mesh.thinInstanceSetBuffer("previousMatrix", previousMatrices, 16, false);
            // (updated by the app: the buffers do not keep their data)
            mesh.thinInstanceBufferUpdated("matrix");
            mesh.thinInstanceBufferUpdated("previousMatrix");
            engine["_rebuildGraphicsResources"]();
            const storage = mesh._thinInstanceDataStorage;
            const current = held.get(storage.matrixBuffer!.getBuffer()!)!;
            const previous = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
            expect([current[12], current[28]]).toEqual([3, Still]);
            expect([previous[12], previous[28]]).toEqual([2, Still]);
        });

        // Instance buffers written by the app (manual update of the world matrices) with automatic previous matrices: the previous matrices are
        // the world matrices the app wrote for the previous frame, in each eye (the buffers are shared by the eyes on WebGL)
        it.each(ThinInstanceViews)("give manually updated instance buffers the matrices of the previous frame, drawn by $name", (views) => {
            scene.needsPreviousWorldMatrices = true;
            mesh.manualUpdateOfWorldMatrixInstancedBuffer = true;
            const instanceStorage = (mesh as any)._instanceDataStorage.dataStorageRenderPass;
            // the uploads of the previous matrices after a draw of the same frame (none: the views of a frame all read the previous frame)
            let drawnFrame = -1;
            const lateUploads: number[] = [];
            const held = TrackBuffers((buffer) => {
                if (buffer === instanceStorage.instancesPreviousBuffer?.getBuffer() && drawnFrame === frame) {
                    lateUploads.push(frame);
                }
            });
            let frame = 0;
            vi.spyOn(scene, "getFrameId").mockImplementation(() => frame);
            const subMesh = mesh.subMeshes[0];
            instanceStorage.instancesData = new Float32Array(instanceStorage.instancesBufferSize / 4);
            instanceStorage.instancesPreviousData = new Float32Array(instanceStorage.instancesBufferSize / 4);
            vi.spyOn(mesh, "_bind").mockImplementation(() => mesh);
            const draws: { frame: number; previous: number; current: number }[] = [];
            vi.spyOn(mesh, "_draw").mockImplementation(() => {
                draws.push({
                    frame,
                    previous: held.get(instanceStorage.instancesPreviousBuffer.getBuffer())![12],
                    current: held.get(instanceStorage.instancesBuffer.getBuffer())![12],
                });
                drawnFrame = frame;
                return mesh;
            });
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const alone = new FreeCamera("alone", Vector3.Zero(), scene);
            const effect = recordingEffect();
            for (frame = 0; frame < Moves.length; frame++) {
                Matrix.Translation(Moves[frame], 0, 0).copyToArray(mesh.worldMatrixInstancedBuffer);
                for (const view of views.views(left, right, alone)) {
                    scene.activeCamera = view;
                    const batch = { mustReturn: false, renderSelf: { [subMesh._id]: true }, visibleInstances: { [subMesh._id]: null }, hardwareInstancedRendering: {} };
                    (batch as any).parent = instanceStorage;
                    mesh._renderWithInstances(subMesh, 0, batch as any, effect, engine);
                }
            }
            camera.dispose();
            alone.dispose();
            // (the first frame creates the buffers: its previous matrices are not defined)
            for (const draw of draws.filter((draw) => draw.frame > 0)) {
                expect(draw.previous).toBe(Moves[draw.frame - 1]);
                expect(draw.current).toBe(Moves[draw.frame]);
            }
            expect(lateUploads).toEqual([]);
        });

        // 2 -> 1 -> 2 shrink/regrow without a matrix edit must refresh the newly re-exposed previous matrix slot
        it("refreshes newly active thin instance previous matrices when thinInstanceCount shrinks and regrows without a matrix edit", () => {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            let uploadCount = 0;
            const held = TrackBuffers((buffer) => {
                if (buffer === mesh._thinInstanceDataStorage.previousMatrixBuffer?.getBuffer()) {
                    uploadCount++;
                }
            });
            mesh.thinInstanceAdd([Matrix.Translation(0, 0, 0), Matrix.Translation(10, 0, 0)]);
            const storage = mesh._thinInstanceDataStorage;
            const subMesh = mesh.subMeshes[0];
            vi.spyOn(mesh, "_bind").mockImplementation(() => mesh);
            let lastPrevious: number[] = [];
            let lastCurrent: number[] = [];
            vi.spyOn(mesh, "_draw").mockImplementation(() => {
                const previous = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
                const current = held.get(storage.matrixBuffer!.getBuffer()!)!;
                lastPrevious = [previous[12], previous[28]];
                lastCurrent = [current[12], current[28]];
                return mesh;
            });
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const effect = recordingEffect();
            const drawStereoFrame = () => {
                engine.beginFrame();
                for (const eye of [left, right]) {
                    scene.activeCamera = eye;
                    mesh._renderWithThinInstances(subMesh, 0, effect, engine);
                }
                engine.endFrame();
            };

            // Frame 0: both instances active at [0, 10]
            drawStereoFrame();
            expect(lastCurrent).toEqual([0, 10]);
            expect(lastPrevious).toEqual([0, 10]);

            // Frame 1: move instance B to 20 while both are active
            mesh.thinInstanceSetMatrixAt(1, Matrix.Translation(20, 0, 0));
            drawStereoFrame();
            expect(lastCurrent).toEqual([0, 20]);
            expect(lastPrevious).toEqual([0, 10]);

            // Frame 2: shrink to 1 without editing any matrix (only slot 0 is uploaded)
            mesh.thinInstanceCount = 1;
            drawStereoFrame();
            expect(lastCurrent[0]).toBe(0);
            expect(lastPrevious[0]).toBe(0);

            // Frame 3: regrow to 2 without editing any matrix — slot 1 must catch up to 20 (zero motion)
            mesh.thinInstanceCount = 2;
            drawStereoFrame();
            expect(lastCurrent).toEqual([0, 20]);
            expect(lastPrevious).toEqual([0, 20]);

            // Frame 4: steady — no further uploads
            const uploadsBeforeSteady = uploadCount;
            drawStereoFrame();
            expect(lastCurrent).toEqual([0, 20]);
            expect(lastPrevious).toEqual([0, 20]);
            expect(uploadCount).toBe(uploadsBeforeSteady);

            camera.dispose();
        });

        it.each(["mesh", "engine"])("keeps staged thin instance transforms out of velocity history until upload via %s", (upload) => {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            const held = TrackBuffers();
            mesh.thinInstanceAdd(Matrix.Translation(1, 0, 0));
            const storage = mesh._thinInstanceDataStorage;
            const effect = recordingEffect();
            const draws: number[][] = [];
            vi.spyOn(mesh, "_bind").mockImplementation(() => mesh);
            vi.spyOn(mesh, "_draw").mockImplementation(() => {
                draws.push([held.get(storage.previousMatrixBuffer!.getBuffer()!)![12], held.get(storage.matrixBuffer!.getBuffer()!)![12]]);
                return mesh;
            });
            const drawFrame = (previous: number, current: number) => {
                engine.beginFrame();
                mesh._renderWithThinInstances(mesh.subMeshes[0], 0, effect, engine);
                mesh._renderWithThinInstances(mesh.subMeshes[0], 0, effect, engine);
                engine.endFrame();
                expect(draws.splice(0)).toEqual([
                    [previous, current],
                    [previous, current],
                ]);
            };

            drawFrame(1, 1);
            mesh.thinInstanceSetMatrixAt(0, Matrix.Translation(5, 0, 0), false);
            drawFrame(1, 1);
            drawFrame(1, 1);
            if (upload === "engine") {
                engine.updateDynamicVertexBuffer(storage.matrixBuffer!.getBuffer()!, storage.matrixData!, 0, 64);
            } else {
                mesh.thinInstanceBufferUpdated("matrix");
            }
            drawFrame(1, 5);
            drawFrame(5, 5);
        });

        it.each(["range", "array", "engine"])("advances only uploaded thin instance matrices after a partial %s update", (upload) => {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            const held = TrackBuffers();
            const matrices = new Float32Array(32);
            Matrix.Translation(1, 0, 0).copyToArray(matrices, 0);
            Matrix.Translation(2, 0, 0).copyToArray(matrices, 16);
            mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
            const storage = mesh._thinInstanceDataStorage;
            const effect = recordingEffect();
            vi.spyOn(mesh, "_bind").mockImplementation(() => mesh);
            vi.spyOn(mesh, "_draw").mockImplementation(() => mesh);
            const drawFrame = (previous: number[], current: number[]) => {
                engine.beginFrame();
                for (let eye = 0; eye < 2; eye++) {
                    mesh._renderWithThinInstances(mesh.subMeshes[0], 0, effect, engine);
                    const before = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
                    const now = held.get(storage.matrixBuffer!.getBuffer()!)!;
                    expect([before[12], before[28]]).toEqual(previous);
                    expect([now[12], now[28]]).toEqual(current);
                }
                engine.endFrame();
            };

            // The very first draw also has to use the initial upload, not the staged array.
            mesh.thinInstanceSetMatrixAt(0, Matrix.Translation(5, 0, 0), false);
            drawFrame([1, 2], [1, 2]);
            if (upload === "range") {
                mesh.thinInstanceSetMatrixAt(1, Matrix.Translation(6, 0, 0), false);
                mesh.thinInstancePartialBufferUpdate("matrix", 1, 1);
            } else {
                // An external payload can differ from the CPU array and be reused immediately.
                const patch = new Float32Array(32);
                Matrix.Translation(6, 0, 0).copyToArray(patch, 0);
                if (upload === "engine") {
                    engine.updateDynamicVertexBuffer(storage.matrixBuffer!.getBuffer()!, patch, 64, 64);
                } else {
                    mesh.thinInstancePartialBufferUpdate("matrix", patch.subarray(0, 16), 16);
                }
                patch.fill(0);
            }
            drawFrame([1, 2], [1, 6]);
            drawFrame([1, 6], [1, 6]);
            mesh.thinInstancePartialBufferUpdate("matrix", 1, 0);
            drawFrame([1, 6], [5, 6]);
            drawFrame([5, 6], [5, 6]);

            // Two disjoint writes must not copy the CPU data between them.
            const gpuBuffer = storage.matrixBuffer!.getBuffer()!;
            const values = new Float32Array([7, 8]);
            engine.updateDynamicVertexBuffer(gpuBuffer, values, 12 * 4, 4);
            engine.updateDynamicVertexBuffer(gpuBuffer, values.subarray(1), 28 * 4);
            drawFrame([5, 6], [7, 8]);
            drawFrame([7, 8], [7, 8]);
        });

        // Automatic -> explicit previousMatrix (with movement) -> automatic, and matrix removal -> new matrix list
        it("invalidates stale automatic thin instance snapshots across explicit previousMatrix and matrix removal transitions", () => {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            const held = TrackBuffers();
            const matrices = new Float32Array(16);
            Matrix.Translation(0, 0, 0).copyToArray(matrices, 0);
            mesh.thinInstanceSetBuffer("matrix", matrices, 16, false);
            const storage = mesh._thinInstanceDataStorage;
            const subMesh = mesh.subMeshes[0];
            vi.spyOn(mesh, "_bind").mockImplementation(() => mesh);
            let lastPrevious = Number.NaN;
            let lastCurrent = Number.NaN;
            vi.spyOn(mesh, "_draw").mockImplementation(() => {
                const previous = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
                const current = held.get(storage.matrixBuffer!.getBuffer()!)!;
                lastPrevious = previous[12];
                lastCurrent = current[12];
                return mesh;
            });
            const effect = recordingEffect();
            const drawFrame = () => {
                engine.beginFrame();
                mesh._renderWithThinInstances(subMesh, 0, effect, engine);
                engine.endFrame();
            };

            // Automatic frames 0 and 1: move 0 -> 1 (snapshot captures 1)
            drawFrame();
            expect([lastPrevious, lastCurrent]).toEqual([0, 0]);
            Matrix.Translation(1, 0, 0).copyToArray(matrices, 0);
            mesh.thinInstanceBufferUpdated("matrix");
            drawFrame();
            expect([lastPrevious, lastCurrent]).toEqual([0, 1]);

            // App takes over explicit previousMatrix and moves the instance to 5 while explicit history is active
            const explicitPrevious = new Float32Array(16);
            Matrix.Translation(4, 0, 0).copyToArray(explicitPrevious, 0);
            mesh.thinInstanceSetBuffer("previousMatrix", explicitPrevious, 16, false);
            Matrix.Translation(5, 0, 0).copyToArray(matrices, 0);
            mesh.thinInstanceBufferUpdated("matrix");
            drawFrame();
            expect([lastPrevious, lastCurrent]).toEqual([4, 5]);

            // App clears explicit previousMatrix back to automatic: must seed from current (5), not pre-explicit snapshot (1)
            mesh.thinInstanceSetBuffer("previousMatrix", null);
            drawFrame();
            expect([lastPrevious, lastCurrent]).toEqual([5, 5]);

            // Subsequent automatic motion advances from 5 -> 6
            Matrix.Translation(6, 0, 0).copyToArray(matrices, 0);
            mesh.thinInstanceBufferUpdated("matrix");
            drawFrame();
            expect([lastPrevious, lastCurrent]).toEqual([5, 6]);

            // Removing the matrix list invalidates the automatic snapshot before a fresh matrix list is installed
            mesh.thinInstanceSetBuffer("matrix", null);
            const replacement = new Float32Array(16);
            Matrix.Translation(20, 0, 0).copyToArray(replacement, 0);
            mesh.thinInstanceSetBuffer("matrix", replacement, 16, false);
            drawFrame();
            expect([lastPrevious, lastCurrent]).toEqual([20, 20]);
        });
    });

    describe("rendered by the scene", () => {
        // The object based motion blur of each eye (and the reprojection of IBL shadows) reads the velocity the geometry buffer rendered for
        // that eye right before it: that render must read the eye's own previous frame
        it("renders the velocity of each eye for its motion blur from the eye's previous frame", async () => {
            // (the null engine has no attachments to clear)
            vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation((target, isCube, onBeforeUnbind) =>
                engine.unBindFramebuffer(target, isCube, onBeforeUnbind)
            );
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            scene.activeCamera = camera;
            // (with the geometry buffer: the prepass renders the velocity through the materials, see the prepass configuration above)
            const motionBlur = new MotionBlurPostProcess("motionBlur", scene, 1, camera, undefined, undefined, undefined, undefined, undefined, true);
            motionBlur.isObjectBased = true;
            const geometryBuffer = scene.geometryBufferRenderer!;
            expect(geometryBuffer.enableVelocity).toBe(true);
            const subMesh = mesh.subMeshes[0];
            await vi.waitFor(() => expect(geometryBuffer.isReady(subMesh, false)).toBe(true));
            vi.spyOn(mesh, "_processRendering").mockImplementation(() => mesh);
            const gBuffer = geometryBuffer.getGBuffer();
            // what each eye renders: its view-projection, and the previous one its velocity was rendered with
            const events: { eye: string; what: string; viewProjection: number[]; previousViewProjection?: number[] }[] = [];
            const customRender = gBuffer.customRenderFunction;
            gBuffer.customRenderFunction = (...args) => {
                bound = {};
                customRender(...args);
                events.push({
                    eye: scene.activeCamera!.name,
                    what: "velocity",
                    viewProjection: Array.from(scene.getTransformMatrix().asArray()),
                    previousViewProjection: bound.previousViewProjection,
                });
            };
            motionBlur.onApplyObservable.add(() => {
                events.push({ eye: scene.activeCamera!.name, what: "motion blur", viewProjection: Array.from(scene.getTransformMatrix().asArray()) });
            });
            vi.spyOn(motionBlur, "isReady").mockReturnValue(true);

            for (let frame = 0; frame < Frames; frame++) {
                camera.position.x = frame * 0.1;
                scene.render();
            }

            const velocities = events.filter((event) => event.what === "velocity");
            for (const eye of [left, right]) {
                const ofEye = velocities.filter((event) => event.eye === eye.name);
                expect(ofEye.length).toBeGreaterThanOrEqual(Frames);
                for (let index = 1; index < ofEye.length; index++) {
                    expect(ofEye[index].previousViewProjection).toEqual(ofEye[index - 1].viewProjection);
                }
            }
            // the motion blur of an eye reads the velocity rendered for that eye
            const blurred = events.filter((event) => event.what === "motion blur").map((event) => event.eye);
            expect(blurred.filter((eye) => eye === left.name).length).toBeGreaterThanOrEqual(Frames - 1);
            expect(blurred.filter((eye) => eye === right.name).length).toBeGreaterThanOrEqual(Frames - 1);
            for (let index = 0; index < events.length; index++) {
                if (events[index].what === "motion blur") {
                    const velocity = events
                        .slice(0, index)
                        .reverse()
                        .find((event) => event.what === "velocity")!;
                    expect(velocity.eye).toBe(events[index].eye);
                }
            }
            motionBlur.dispose(camera);
        });
    });

    describe("rendered by a frame graph", () => {
        // The object renderer task renders each eye with its rig parent cleared (for the viewport of the eye): the geometry rendering must
        // still read and write the history of the eye being rendered, not the first eye's
        it("renders the velocity of each eye from the eye's previous frame, through the geometry renderer task", async () => {
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            vi.spyOn(FrameGraphRenderContext.prototype, "bindRenderTarget").mockImplementation(() => {});
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            scene.activeCamera = camera;
            const frameGraph = new FrameGraph(scene);
            // the null engine does not create the textures of the frame graph
            vi.spyOn(frameGraph.textureManager, "_allocateTextures").mockImplementation(() => {});
            vi.spyOn(FrameGraphRenderContext.prototype, "createRenderTarget").mockImplementation(() => ({ renderTargetWrapper: undefined, dispose: () => {} }) as never);
            const task = new FrameGraphGeometryRendererTask("geometry", frameGraph, scene);
            task.camera = camera;
            task.objectList = { meshes: [mesh], particleSystems: [] };
            task.textureDescriptions = [
                { type: Constants.PREPASS_VELOCITY_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: Constants.TEXTUREFORMAT_RGBA },
            ];
            frameGraph.addTask(task);
            await frameGraph.buildAsync(false);
            const renderFrame = () => {
                camera.update();
                engine.beginFrame();
                frameGraph.execute();
                engine.endFrame();
            };

            // what each eye draws: its view-projection, and the previous one its velocity is rendered with
            const draws: { eye: string; eyeIndex: number; slot: number; viewProjection: number[]; previousViewProjection: number[] }[] = [];
            const bind = MaterialHelperGeometryRendering.Bind;
            vi.spyOn(MaterialHelperGeometryRendering, "Bind").mockImplementation((renderPassId, effect, drawn, world, material) => {
                bound = {};
                bind(renderPassId, effect, drawn, world, material);
                draws.push({
                    eye: scene.activeCamera!.name,
                    eyeIndex: [left, right].indexOf(scene.activeCamera!),
                    // the slot of everything kept per eye (the geometry rendering, the instances)
                    slot: GetEyeIndex(scene.activeCamera),
                    viewProjection: Array.from(scene.getTransformMatrix().asArray()),
                    previousViewProjection: bound.previousViewProjection!,
                });
            });

            // (the materials compile their geometry effects in the first frames)
            await vi.waitFor(() => {
                renderFrame();
                expect(draws.length).toBeGreaterThan(0);
            });
            draws.length = 0;
            for (let frame = 0; frame < Frames; frame++) {
                // the head moves on the first frames, then stops
                camera.position.x = Math.min(frame, 2) * 0.1;
                renderFrame();
            }

            for (const [index, eye] of [left, right].entries()) {
                const ofEye = draws.filter((draw) => draw.eye === eye.name);
                // each eye draws the mesh once per frame, as itself (not as the head)
                expect(ofEye.length).toBe(Frames);
                expect(ofEye.every((draw) => draw.eyeIndex === index && draw.slot === index)).toBe(true);
                for (let frame = 1; frame < Frames; frame++) {
                    for (let i = 0; i < 16; i++) {
                        expect(ofEye[frame].previousViewProjection[i]).toBeCloseTo(ofEye[frame - 1].viewProjection[i], 6);
                    }
                }
                // a static frame: no velocity
                expect(
                    Velocity({
                        ...(ofEye[Frames - 1] as unknown as Bound),
                        world: Array.from(mesh.getWorldMatrix().asArray()),
                        previousWorld: Array.from(mesh.getWorldMatrix().asArray()),
                    })
                ).toEqual([0, 0]);
            }
            // the eyes are rendered with their rig parent restored afterwards
            expect(left.rigParent).toBe(camera);
            expect(right.rigParent).toBe(camera);
            frameGraph.dispose();
        });

        // Standalone FrameGraph.execute() runs outside Scene.render() (so Scene.getFrameId() stays unchanged):
        // automatic previous instance buffers must still advance per frame and stay shared across both eyes
        it.each([["stereo", true] as const, ["mono", false] as const])(
            "advances automatic thin and manual instance previous buffers through standalone FrameGraph.execute() (%s)",
            async (_label, stereo) => {
                engine.getCaps().instancedArrays = true;
                vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
                vi.spyOn(FrameGraphRenderContext.prototype, "bindRenderTarget").mockImplementation(() => {});
                const held = TrackBuffers();

                // Thin-instanced mesh
                const thinMesh = CreateBox("thinBox", {}, scene);
                thinMesh.material = new StandardMaterial("thinMat", scene);
                thinMesh.thinInstanceAdd([Matrix.Translation(0, 0, 0), Matrix.Translation(10, 0, 0)]);

                // Manually updated instanced mesh
                const manualMesh = CreateBox("manualBox", {}, scene);
                manualMesh.material = new StandardMaterial("manualMat", scene);
                manualMesh.manualUpdateOfWorldMatrixInstancedBuffer = true;
                const manualInstance = manualMesh.createInstance("manualInst");
                manualInstance.alwaysSelectAsActiveMesh = true;

                const camera = stereo ? CreateOffAxisStereoCamera(scene).camera : new FreeCamera("mono", Vector3.Zero(), scene);
                scene.activeCamera = camera;

                const frameGraph = new FrameGraph(scene);
                vi.spyOn(frameGraph.textureManager, "_allocateTextures").mockImplementation(() => {});
                vi.spyOn(FrameGraphRenderContext.prototype, "createRenderTarget").mockImplementation(() => ({ renderTargetWrapper: undefined, dispose: () => {} }) as never);
                const task = new FrameGraphGeometryRendererTask("geometry", frameGraph, scene);
                task.camera = camera;
                task.objectList = { meshes: [thinMesh, manualMesh, manualInstance], particleSystems: [] };
                task.textureDescriptions = [
                    { type: Constants.PREPASS_VELOCITY_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: Constants.TEXTUREFORMAT_RGBA },
                ];
                frameGraph.addTask(task);
                await frameGraph.buildAsync(false);

                const thinDraws: { frame: number; eye: string; previous: number; current: number }[] = [];
                const manualDraws: { frame: number; eye: string; previous: number; current: number }[] = [];
                let currentFrame = -1;

                vi.spyOn(thinMesh, "_draw").mockImplementation(() => {
                    const storage = thinMesh._thinInstanceDataStorage;
                    const previous = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
                    const current = held.get(storage.matrixBuffer!.getBuffer()!)!;
                    thinDraws.push({ frame: currentFrame, eye: scene.activeCamera!.name, previous: previous[12], current: current[12] });
                    return thinMesh;
                });
                vi.spyOn(manualMesh, "_draw").mockImplementation(() => {
                    const instanceStorage = (manualMesh as any)._instanceDataStorage.dataStorageRenderPass;
                    const previous = held.get(instanceStorage.instancesPreviousBuffer.getBuffer())!;
                    const current = held.get(instanceStorage.instancesBuffer.getBuffer())!;
                    manualDraws.push({ frame: currentFrame, eye: scene.activeCamera!.name, previous: previous[12], current: current[12] });
                    return manualMesh;
                });

                const renderStandaloneFrame = () => {
                    camera.update();
                    engine.beginFrame();
                    frameGraph.execute();
                    engine.endFrame();
                };

                // Warm up geometry effects
                await vi.waitFor(() => {
                    renderStandaloneFrame();
                    expect(thinDraws.length).toBeGreaterThan(0);
                    expect(manualDraws.length).toBeGreaterThan(0);
                });
                expect(scene.getFrameId()).toBe(0);

                thinDraws.length = 0;
                manualDraws.length = 0;
                const positions = [0, 1, 2, 2];
                for (let frame = 0; frame < positions.length; frame++) {
                    currentFrame = frame;
                    thinMesh.thinInstanceSetMatrixAt(0, Matrix.Translation(positions[frame], 0, 0));
                    Matrix.Translation(positions[frame], 0, 0).copyToArray(manualMesh.worldMatrixInstancedBuffer, 0);
                    renderStandaloneFrame();
                }

                // Scene.getFrameId() never moved because Scene.render() was never called
                expect(scene.getFrameId()).toBe(0);

                const expectedDrawsPerFrame = stereo ? 2 : 1;
                expect(thinDraws.length).toBe(positions.length * expectedDrawsPerFrame);
                expect(manualDraws.length).toBe(positions.length * expectedDrawsPerFrame);
                for (let frame = 1; frame < positions.length; frame++) {
                    const thinOfFrame = thinDraws.filter((draw) => draw.frame === frame);
                    const manualOfFrame = manualDraws.filter((draw) => draw.frame === frame);
                    expect(thinOfFrame.length).toBe(expectedDrawsPerFrame);
                    expect(manualOfFrame.length).toBe(expectedDrawsPerFrame);
                    for (const draw of thinOfFrame) {
                        expect(draw.current).toBe(positions[frame]);
                        expect(draw.previous).toBe(positions[frame - 1]);
                    }
                    for (const draw of manualOfFrame) {
                        expect(draw.current).toBe(positions[frame]);
                        expect(draw.previous).toBe(positions[frame - 1]);
                    }
                }

                frameGraph.dispose();
                camera.dispose();
                manualInstance.dispose();
                manualMesh.dispose();
                thinMesh.dispose();
            }
        );

        // An auxiliary FrameGraph executing twice between the left and right eyes of an in-progress Scene.render()
        // must not advance the scene-wide instance history token and overwrite the right eye's previous matrices
        it("keeps stereo eyes on the same previous instance matrices when an auxiliary FrameGraph executes twice between eyes during Scene.render()", async () => {
            engine.getCaps().instancedArrays = true;
            scene.needsPreviousWorldMatrices = true;
            const held = TrackBuffers();

            const thinMesh = CreateBox("auxThinBox", {}, scene);
            thinMesh.material = new StandardMaterial("auxThinMat", scene);
            thinMesh.thinInstanceAdd([Matrix.Translation(0, 0, 0), Matrix.Translation(10, 0, 0)]);

            const manualMesh = CreateBox("auxManualBox", {}, scene);
            manualMesh.material = new StandardMaterial("auxManualMat", scene);
            manualMesh.manualUpdateOfWorldMatrixInstancedBuffer = true;
            const manualInstance = manualMesh.createInstance("auxManualInst");
            manualInstance.alwaysSelectAsActiveMesh = true;

            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            scene.activeCamera = camera;

            const auxGraph = new FrameGraph(scene);
            await auxGraph.buildAsync(false);

            const thinDraws: { frame: number; eye: string; previous: number; current: number }[] = [];
            const manualDraws: { frame: number; eye: string; previous: number; current: number }[] = [];
            let currentFrame = -1;
            let auxExecutions = 0;

            vi.spyOn(thinMesh, "_draw").mockImplementation(() => {
                const storage = thinMesh._thinInstanceDataStorage;
                const previous = held.get(storage.previousMatrixBuffer!.getBuffer()!)!;
                const current = held.get(storage.matrixBuffer!.getBuffer()!)!;
                thinDraws.push({ frame: currentFrame, eye: scene.activeCamera!.name, previous: previous[12], current: current[12] });
                return thinMesh;
            });
            vi.spyOn(manualMesh, "_draw").mockImplementation(() => {
                const instanceStorage = (manualMesh as any)._instanceDataStorage.dataStorageRenderPass;
                const previous = held.get(instanceStorage.instancesPreviousBuffer.getBuffer())!;
                const current = held.get(instanceStorage.instancesBuffer.getBuffer())!;
                manualDraws.push({ frame: currentFrame, eye: scene.activeCamera!.name, previous: previous[12], current: current[12] });
                return manualMesh;
            });

            const observer = scene.onAfterCameraRenderObservable.add((renderedCamera) => {
                if (renderedCamera === left) {
                    // Execute the same auxiliary graph twice between left and right eyes within Scene.render()
                    auxGraph.execute();
                    auxGraph.execute();
                    auxExecutions += 2;
                }
            });

            // Warm up effects and allocate manual instance world-matrix buffer
            await vi.waitFor(() => {
                engine.beginFrame();
                scene.render();
                engine.endFrame();
                expect(thinDraws.length).toBeGreaterThan(0);
                expect(manualDraws.length).toBeGreaterThan(0);
            });
            thinDraws.length = 0;
            manualDraws.length = 0;
            auxExecutions = 0;

            const positions = [0, 1, 2, 2];
            for (let frame = 0; frame < positions.length; frame++) {
                currentFrame = frame;
                thinMesh.thinInstanceSetMatrixAt(0, Matrix.Translation(positions[frame], 0, 0));
                Matrix.Translation(positions[frame], 0, 0).copyToArray(manualMesh.worldMatrixInstancedBuffer, 0);
                engine.beginFrame();
                scene.render();
                engine.endFrame();
            }

            expect(auxExecutions).toBe(positions.length * 2);
            for (let frame = 1; frame < positions.length; frame++) {
                const thinOfFrame = thinDraws.filter((draw) => draw.frame === frame);
                const manualOfFrame = manualDraws.filter((draw) => draw.frame === frame);
                expect(thinOfFrame.map((d) => d.eye)).toEqual([left.name, right.name]);
                expect(manualOfFrame.map((d) => d.eye)).toEqual([left.name, right.name]);
                for (const draw of thinOfFrame) {
                    expect(draw.current).toBe(positions[frame]);
                    expect(draw.previous).toBe(positions[frame - 1]);
                }
                for (const draw of manualOfFrame) {
                    expect(draw.current).toBe(positions[frame]);
                    expect(draw.previous).toBe(positions[frame - 1]);
                }
            }

            scene.onAfterCameraRenderObservable.remove(observer);
            auxGraph.dispose();
            camera.dispose();
            manualInstance.dispose();
            manualMesh.dispose();
            thinMesh.dispose();
        });
    });

    describe("first draw seeding and prepass bone gating", () => {
        // A stationary translated mesh seen for the first time by an eye must seed its previous world matrix
        // with its current world matrix (not identity), whether eye 0 or eye 1 draws it first
        it("seeds newly seen eyes with the mesh current world matrix on the first geometry buffer draw", async () => {
            const renderer = new GeometryBufferRenderer(scene);
            renderer.enableVelocity = true;
            mesh.position.set(3, 2, 1);
            mesh.computeWorldMatrix(true);
            const subMesh = mesh.subMeshes[0];
            await vi.waitFor(() => expect(renderer.isReady(subMesh, false)).toBe(true));
            vi.spyOn(mesh, "_processRendering").mockImplementation(() => mesh);
            const opaque = new SmartArray<SubMesh>(1);
            const empty = new SmartArray<SubMesh>(0);
            opaque.push(subMesh);

            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            camera.update();

            const drawEye = (eye: Camera) => {
                scene.activeCamera = eye;
                scene.setTransformMatrix(eye.getViewMatrix(true), eye.getProjectionMatrix());
                bound = {};
                renderer.getGBuffer().customRenderFunction(opaque, empty, empty, empty);
                return {
                    ...(bound as Bound),
                    world: Array.from(mesh.getWorldMatrix().asArray()),
                    viewProjection: Array.from(scene.getTransformMatrix().asArray()),
                    bones: Array.from(bones),
                };
            };

            // Left eye draws first (frame 0), right eye does not see the mesh yet
            const leftFirst = drawEye(left);
            expect(leftFirst.previousWorld).toEqual(leftFirst.world);
            expect(Velocity(leftFirst)).toEqual([0, 0]);

            // Right eye sees the stationary translated mesh for the first time (frame 1): no false motion from origin
            const rightFirst = drawEye(right);
            expect(rightFirst.previousWorld).toEqual(rightFirst.world);
            expect(Velocity(rightFirst)).toEqual([0, 0]);

            // Also verify reverse order on a second mesh: right eye sees it first, camera moves, then left eye sees it first
            const mesh2 = CreateBox("box2", {}, scene);
            mesh2.material = new StandardMaterial("mat2", scene);
            mesh2.position.set(-4, 1, 2);
            mesh2.computeWorldMatrix(true);
            const subMesh2 = mesh2.subMeshes[0];
            await vi.waitFor(() => expect(renderer.isReady(subMesh2, false)).toBe(true));
            vi.spyOn(mesh2, "_processRendering").mockImplementation(() => mesh2);
            const opaque2 = new SmartArray<SubMesh>(1);
            opaque2.push(subMesh2);

            const drawMesh2Eye = (eye: Camera) => {
                scene.activeCamera = eye;
                scene.setTransformMatrix(eye.getViewMatrix(true), eye.getProjectionMatrix());
                bound = {};
                renderer.getGBuffer().customRenderFunction(opaque2, empty, empty, empty);
                return {
                    ...(bound as Bound),
                    world: Array.from(mesh2.getWorldMatrix().asArray()),
                    viewProjection: Array.from(scene.getTransformMatrix().asArray()),
                    bones: Array.from(bones),
                };
            };

            const rightFirst2 = drawMesh2Eye(right);
            expect(rightFirst2.previousWorld).toEqual(rightFirst2.world);
            expect(Velocity(rightFirst2)).toEqual([0, 0]);

            camera.position.x = 1.5;
            camera.update();
            const leftFirst2 = drawMesh2Eye(left);
            expect(leftFirst2.previousWorld).toEqual(leftFirst2.world);
            expect(Velocity(leftFirst2)).toEqual([0, 0]);

            mesh2.dispose();
            camera.dispose();
        });

        // Depth-only prepass returns -1 for velocity attachments: must not bind or allocate per-eye bone history,
        // while index 0 velocity and linear velocity must bind per-eye bone history
        it("skips per-eye bone history allocation when prepass has no velocity output and supports index 0 and linear velocity", () => {
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const effect = recordingEffect();

            // 1. Depth-only prepass: getIndex returns -1 for both velocity attachments
            Object.defineProperty(scene, "prePassRenderer", {
                value: { enabled: true, currentRTisSceneRT: true, getIndex: () => -1 },
                configurable: true,
            });
            const depthOnlyConfig = new PrePassConfiguration();
            for (const eye of [left, right]) {
                scene.activeCamera = eye;
                bound = {};
                BindBonesParameters(mesh, effect, depthOnlyConfig);
                expect(bound.previousBones).toBeUndefined();
            }
            expect(Object.keys(depthOnlyConfig.previousBones)).toHaveLength(0);
            expect((depthOnlyConfig as any)._eyeConfigurations).toBeNull();

            // 2. Velocity at attachment index 0 (falsy index, must still be active) and linear velocity
            for (const velocityType of [Constants.PREPASS_VELOCITY_TEXTURE_TYPE, Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE]) {
                Object.defineProperty(scene, "prePassRenderer", {
                    value: { enabled: true, currentRTisSceneRT: true, getIndex: (type: number) => (type === velocityType ? 0 : -1) },
                    configurable: true,
                });
                const config = new PrePassConfiguration();
                Matrix.Translation(1, 0, 0).copyToArray(bones);
                scene.activeCamera = left;
                bound = {};
                BindBonesParameters(mesh, effect, config);
                expect(bound.previousBones).toEqual(Array.from(bones));

                scene.activeCamera = right;
                bound = {};
                BindBonesParameters(mesh, effect, config);
                expect(bound.previousBones).toEqual(Array.from(bones));

                // Next frame: move bones and confirm each eye gets its own previous bones
                Matrix.Translation(2, 0, 0).copyToArray(bones);
                scene.activeCamera = left;
                bound = {};
                BindBonesParameters(mesh, effect, config);
                expect(bound.previousBones![12]).toBe(1);

                scene.activeCamera = right;
                bound = {};
                BindBonesParameters(mesh, effect, config);
                expect(bound.previousBones![12]).toBe(1);
            }

            camera.dispose();
        });

        // Offscreen RenderTargetTextures with their own prepass enabled for object motion blur must still upload
        // mPreviousBones, while non-prepass RTTs and effects that do not write skinned velocity must not
        it("binds previous bones for offscreen prepass velocity targets and skips non-velocity passes or effects", () => {
            vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            const camera = new FreeCamera("rttCam", Vector3.Zero(), scene);
            scene.activeCamera = camera;

            const prePassRenderer = scene.enablePrePassRenderer()!;
            const velocityRtt = new RenderTargetTexture("velocityRtt", 128, scene);
            const motionBlur = new MotionBlurPostProcess("rttMotionBlur", scene, 1, camera, undefined, engine, undefined, undefined, undefined, false);
            camera.detachPostProcess(motionBlur);
            motionBlur.isObjectBased = true;
            velocityRtt.addPostProcess(motionBlur);
            velocityRtt._prePassRenderTarget = prePassRenderer._createRenderTarget("velocityRtt_prePass", velocityRtt);

            const plainRtt = new RenderTargetTexture("plainRtt", 128, scene);
            plainRtt._prePassRenderTarget = prePassRenderer._createRenderTarget("plainRtt_prePass", plainRtt);

            // Force prepass layout update so velocityRtt._prePassRenderTarget is enabled with velocity while plainRtt is disabled
            prePassRenderer.markAsDirty();
            prePassRenderer._updateForFrame();
            expect(velocityRtt._prePassRenderTarget.enabled).toBe(true);
            expect(plainRtt._prePassRenderTarget.enabled).toBe(false);
            expect(
                prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE) !== -1 || prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) !== -1
            ).toBe(true);

            const config = new PrePassConfiguration();
            const velocityEffect = recordingEffect("#define PREPASS_VELOCITY\n#define BONES_VELOCITY_ENABLED\n");
            const nonVelocityEffect = recordingEffect("#define PREPASS\n#define BONES_VELOCITY_ENABLED\n");
            const nonSkinnedVelocityEffect = recordingEffect("#define PREPASS_VELOCITY\n");

            // Active pass is the offscreen velocity RTT (currentRTisSceneRT === false)
            prePassRenderer._setRenderTarget(velocityRtt._prePassRenderTarget);
            expect(prePassRenderer.currentRTisSceneRT).toBe(false);

            // Non-velocity effect and effect without BONES_VELOCITY_ENABLED must not upload or allocate bone history
            Matrix.Translation(1, 0, 0).copyToArray(bones);
            bound = {};
            BindBonesParameters(mesh, nonVelocityEffect, config);
            expect(bound.previousBones).toBeUndefined();
            BindBonesParameters(mesh, nonSkinnedVelocityEffect, config);
            expect(bound.previousBones).toBeUndefined();
            expect(Object.keys(config.previousBones)).toHaveLength(0);

            // Frame 0 on offscreen velocity RTT with velocity-writing effect: seeds and binds previous bones
            bound = {};
            BindBonesParameters(mesh, velocityEffect, config);
            expect(bound.previousBones).toEqual(Array.from(bones));

            // Plain offscreen RTT without its own prepass enabled must not upload or overwrite bone history
            prePassRenderer._setRenderTarget(plainRtt._prePassRenderTarget);
            Matrix.Translation(99, 0, 0).copyToArray(bones);
            bound = {};
            BindBonesParameters(mesh, velocityEffect, config);
            expect(bound.previousBones).toBeUndefined();

            // Frame 1 on offscreen velocity RTT with animated bones: must upload Frame 0's bones (x=1), not 99 or 3
            prePassRenderer._setRenderTarget(velocityRtt._prePassRenderTarget);
            Matrix.Translation(3, 0, 0).copyToArray(bones);
            bound = {};
            BindBonesParameters(mesh, velocityEffect, config);
            expect(bound.previousBones![12]).toBe(1);

            // Frame 2: uploads Frame 1's bones (x=3)
            Matrix.Translation(5, 0, 0).copyToArray(bones);
            bound = {};
            BindBonesParameters(mesh, velocityEffect, config);
            expect(bound.previousBones![12]).toBe(3);

            // Excluded skinned mesh while the velocity-writing effect is still bound must bind the current pose
            // as mPreviousBones (zero bone velocity) without advancing stored bone history
            Matrix.Translation(7, 0, 0).copyToArray(bones);
            prePassRenderer.excludedSkinnedMesh.push(mesh);
            bound = {};
            BindBonesParameters(mesh, velocityEffect, config);
            expect(bound.previousBones![12]).toBe(7);
            const rttHistory = config._getEyeConfiguration(scene, velocityRtt._prePassRenderTarget);
            expect(rttHistory.previousBones[mesh.uniqueId][12]).toBe(5);

            motionBlur.dispose();
            velocityRtt.dispose();
            plainRtt.dispose();
            camera.dispose();
        });

        // End-to-end PBRMaterial regression: renders a uniform-skinned mesh into both a custom velocity RTT and the
        // main scene prepass across frames, asserting both receive the prior pose as mPreviousBones, and verifies
        // excluding the mesh after the velocity effect is compiled binds the current pose without advancing history.
        it("binds prior bone pose in real PBR draws across both custom velocity RTT and scene prepass, and stays in sync on post-compile exclusion", async () => {
            vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation(() => {});
            const camera = new FreeCamera("pbrVelCam", new Vector3(0, 0, -5), scene);
            camera.setTarget(Vector3.Zero());
            scene.activeCamera = camera;
            mesh.setEnabled(false);

            const skinnedMesh = CreateBox("uniformSkinnedPbr", { size: 1 }, scene);
            const vertCount = skinnedMesh.getTotalVertices();
            const indices = new Float32Array(vertCount * 4);
            const weights = new Float32Array(vertCount * 4);
            for (let v = 0; v < vertCount; v++) {
                indices[v * 4] = 0;
                weights[v * 4] = 1;
            }
            skinnedMesh.setVerticesData(VertexBuffer.MatricesIndicesKind, indices);
            skinnedMesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
            const realSkeleton = new Skeleton("pbrSkel", "pbrSkel", scene);
            realSkeleton.useTextureToStoreBoneMatrices = false;
            const bone0 = new Bone("bone0", realSkeleton, null, Matrix.Identity());
            skinnedMesh.skeleton = realSkeleton;

            const pbr = new PBRMaterial("pbrVelMat", scene);
            pbr.unlit = true;
            skinnedMesh.material = pbr;

            const prePassRenderer = scene.enablePrePassRenderer()!;
            const sceneMotionBlur = new MotionBlurPostProcess("sceneMB", scene, 1, camera, undefined, engine, undefined, undefined, undefined, false);
            sceneMotionBlur.isObjectBased = true;

            const velocityRtt = new RenderTargetTexture("customVelRtt", 128, scene);
            velocityRtt.renderList = [skinnedMesh];
            velocityRtt.activeCamera = camera;
            const rttMotionBlur = new MotionBlurPostProcess("rttMB", scene, 1, camera, undefined, engine, undefined, undefined, undefined, false);
            camera.detachPostProcess(rttMotionBlur);
            rttMotionBlur.isObjectBased = true;
            velocityRtt.addPostProcess(rttMotionBlur);
            scene.customRenderTargets.push(velocityRtt);

            const recorded: Array<{ target: unknown; name: string; tx: number }> = [];
            const setMatricesSpy = vi.spyOn(Effect.prototype, "setMatrices").mockImplementation(function (this: Effect, uniformName, matrices) {
                if (uniformName === "mBones" || uniformName === "mPreviousBones") {
                    recorded.push({
                        target: prePassRenderer.getRenderTarget(),
                        name: uniformName,
                        tx: matrices[12],
                    });
                }
                return this;
            });

            const setBoneTx = (tx: number) => {
                bone0.setPosition(new Vector3(tx, 0, 0));
                realSkeleton.prepare(true);
            };

            try {
                // Frame 0 (pose x=1): wait for async shader compilation of both velocity RTT and scene PBR effects
                setBoneTx(1);
                await vi.waitFor(() => {
                    recorded.length = 0;
                    scene.render();
                    const rttPrePassRT = velocityRtt._prePassRenderTarget;
                    expect(rttPrePassRT?.enabled).toBe(true);
                    expect(prePassRenderer.defaultRT.enabled).toBe(true);
                    expect(recorded.filter((r) => r.target === rttPrePassRT && r.name === "mPreviousBones").map((r) => r.tx)).toEqual([1]);
                    expect(recorded.filter((r) => r.target === prePassRenderer.defaultRT && r.name === "mPreviousBones").map((r) => r.tx)).toEqual([1]);
                });
                const rttPrePassRT = velocityRtt._prePassRenderTarget!;

                // Frame 1 (pose x=4): custom velocity RTT renders BEFORE the main scene; BOTH must receive Frame 0's pose (x=1)
                recorded.length = 0;
                setBoneTx(4);
                scene.render();
                const rttBones1 = recorded.filter((r) => r.target === rttPrePassRT && r.name === "mBones").map((r) => r.tx);
                const rttPrev1 = recorded.filter((r) => r.target === rttPrePassRT && r.name === "mPreviousBones").map((r) => r.tx);
                const sceneBones1 = recorded.filter((r) => r.target === prePassRenderer.defaultRT && r.name === "mBones").map((r) => r.tx);
                const scenePrev1 = recorded.filter((r) => r.target === prePassRenderer.defaultRT && r.name === "mPreviousBones").map((r) => r.tx);
                expect(rttBones1).toEqual([4]);
                expect(rttPrev1).toEqual([1]);
                expect(sceneBones1).toEqual([4]);
                expect(scenePrev1).toEqual([1]);

                // Exclude skinnedMesh AFTER the velocity effect is already compiled (frozen material keeps old BONES_VELOCITY_ENABLED variant):
                // both targets must bind the current pose (x=9) as mPreviousBones (zero bone velocity) without advancing stored history (still 4)
                pbr.freeze();
                prePassRenderer.excludedSkinnedMesh.push(skinnedMesh);
                recorded.length = 0;
                setBoneTx(9);
                scene.render();
                const rttPrevExcluded = recorded.filter((r) => r.target === rttPrePassRT && r.name === "mPreviousBones").map((r) => r.tx);
                const scenePrevExcluded = recorded.filter((r) => r.target === prePassRenderer.defaultRT && r.name === "mPreviousBones").map((r) => r.tx);
                expect(rttPrevExcluded).toEqual([9]);
                expect(scenePrevExcluded).toEqual([9]);
                expect(pbr.prePassConfiguration._getEyeConfiguration(scene, rttPrePassRT).previousBones[skinnedMesh.uniqueId][12]).toBe(4);
                expect(pbr.prePassConfiguration._getEyeConfiguration(scene, prePassRenderer.defaultRT).previousBones[skinnedMesh.uniqueId][12]).toBe(4);

                // Unfreezing recompiles without BONES_VELOCITY_ENABLED and stops uploading mPreviousBones
                pbr.unfreeze();
                pbr.markDirty(true);
                setBoneTx(12);
                await vi.waitFor(() => {
                    recorded.length = 0;
                    scene.render();
                    expect(recorded.filter((r) => r.target === rttPrePassRT && r.name === "mBones").map((r) => r.tx)).toEqual([12]);
                    expect(recorded.filter((r) => r.target === prePassRenderer.defaultRT && r.name === "mBones").map((r) => r.tx)).toEqual([12]);
                });
                expect(recorded.filter((r) => r.name === "mPreviousBones")).toEqual([]);
            } finally {
                setMatricesSpy.mockRestore();
                rttMotionBlur.dispose();
                sceneMotionBlur.dispose();
                velocityRtt.dispose();
                pbr.dispose();
                realSkeleton.dispose();
                skinnedMesh.dispose();
                camera.dispose();
            }
        });
    });

    describe("allocation", () => {
        // A frame of the eyes allocates nothing once each eye rendered the mesh: the histories are kept in place
        it.each([["a single view", 1] as const, ["the two eyes", 2] as const])("allocates no matrix on steady frames, for %s", async (_name, eyeCount) => {
            const draws = await Promise.all(Holders.map(async (holder) => await holder.create()));
            const { camera, left, right } = CreateOffAxisStereoCamera(scene);
            const alone = new FreeCamera("alone", Vector3.Zero(), scene);
            const views = eyeCount === 2 ? [left, right] : [alone];
            const clone = vi.spyOn(Matrix.prototype, "clone");
            const identity = vi.spyOn(Matrix, "Identity");
            const zero = vi.spyOn(Matrix, "Zero");
            const slice = vi.spyOn(Float32Array.prototype, "slice");
            const counts: number[] = [];
            for (let frame = 0; frame < 6; frame++) {
                camera.position.x = frame * 0.1;
                mesh.position.x = frame * 0.1;
                camera.update();
                mesh.computeWorldMatrix(true);
                clone.mockClear();
                identity.mockClear();
                zero.mockClear();
                slice.mockClear();
                engine.beginFrame();
                for (const view of views) {
                    scene.activeCamera = view;
                    scene.setTransformMatrix(left.getViewMatrix(), left.getProjectionMatrix());
                    for (const draw of draws) {
                        draw();
                    }
                }
                engine.endFrame();
                counts.push(clone.mock.calls.length + identity.mock.calls.length + zero.mock.calls.length + slice.mock.calls.length);
            }
            camera.dispose();
            alone.dispose();
            // the first frame creates the histories
            expect(counts[0]).toBeGreaterThan(0);
            expect(counts.slice(1)).toEqual([0, 0, 0, 0, 0]);
        });
    });
});
