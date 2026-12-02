import { describe, expect, it, vi } from "vitest";
import { DataBuffer } from "core/Buffers/dataBuffer";
import { ComputeShader } from "core/Compute/computeShader.pure";
import { Constants } from "core/Engines/constants";
import { WebGPUComputeContext } from "core/Engines/WebGPU/webgpuComputeContext";
import { type WebGPUCacheSampler } from "core/Engines/WebGPU/webgpuCacheSampler";
import { FrameGraphLightingVolumeTask } from "core/FrameGraph/Tasks/Misc/lightingVolumeTask";
import { DirectionalLight } from "core/Lights/directionalLight.pure";
import { LightingVolume } from "core/Lights/lightingVolume.pure";
import { type ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { Matrix, Vector3 } from "core/Maths/math.vector";

const Mapping = {
    shadowMap: { group: 0, binding: 0 },
    params: { group: 0, binding: 1 },
    positions: { group: 0, binding: 2 },
};

class TestBuffer extends DataBuffer {
    private readonly _resource = {};

    constructor(capacity: number) {
        super();
        this.capacity = capacity;
    }

    public override get underlyingResource() {
        return this._resource;
    }
}

// The GPU resources of a bind group, by binding name.
interface IBoundResources {
    shadowMap?: unknown;
    params?: unknown;
    positions?: unknown;
}

// What one dispatch ran with: the resources of the bind group set on the pass, and the content of the uniform buffer it bound.
interface IDispatch {
    shader: string;
    bound: IBoundResources;
    uniforms: Float32Array;
}

interface ITestLight {
    direction: Vector3;
    position: Vector3;
    orthoLeft: number;
    orthoRight: number;
    orthoBottom: number;
    orthoTop: number;
    shadowMinZ?: number;
    shadowMaxZ?: number;
}

// A directional light for the generator setter, with plain fields in place of the accessors of the class.
function createLight(position: Vector3): ITestLight {
    const fields: ITestLight = {
        direction: new Vector3(0, -1, 0),
        position,
        orthoLeft: -1,
        orthoRight: 1,
        orthoBottom: -1,
        orthoTop: 1,
        shadowMinZ: undefined,
        shadowMaxZ: undefined,
    };
    const light = Object.create(DirectionalLight.prototype);
    for (const key in fields) {
        Object.defineProperty(light, key, { value: fields[key as keyof ITestLight], writable: true, enumerable: true });
    }
    return light;
}

// A shadow generator that recomputes its view from the light when asked for its transform, as the real one does.
function createGenerator(light: ITestLight) {
    const shadowMap = { depthStencilTexture: { _hardwareTexture: { view: {} } } };
    const viewMatrix = Matrix.Identity();
    return {
        shadowMap,
        viewMatrix,
        mapSize: 128,
        getLight: () => light,
        getShadowMap: () => shadowMap,
        getTransformMatrix: () => {
            Matrix.LookAtLHToRef(light.position, light.position.add(light.direction), Vector3.Forward(), viewMatrix);
            return Matrix.Identity();
        },
    };
}

type Generator = ReturnType<typeof createGenerator>;

// A lighting volume driven through its frame graph task, with real compute shaders, compute contexts and uniform buffer on a mocked device.
function setup() {
    const createBindGroup = vi.fn((descriptor: GPUBindGroupDescriptor) => {
        const bound: IBoundResources = {};
        for (const entry of descriptor.entries) {
            if (entry.binding === Mapping.shadowMap.binding) {
                bound.shadowMap = entry.resource;
            } else if (entry.binding === Mapping.params.binding) {
                bound.params = (entry.resource as GPUBufferBinding).buffer;
            } else {
                bound.positions = (entry.resource as GPUBufferBinding).buffer;
            }
        }
        return bound;
    });
    const device = { createBindGroup } as unknown as GPUDevice;
    const pipeline = { getBindGroupLayout: () => ({}) } as unknown as GPUComputePipeline;
    let groupOnPass: IBoundResources = {};
    const pass = { setBindGroup: (_index: number, group: IBoundResources) => (groupOnPass = group) } as unknown as GPUComputePassEncoder;
    const dispatched: string[] = [];
    const dispatches: IDispatch[] = [];
    // Content of each GPU uniform buffer.
    const uploads = new Map<unknown, Float32Array>();
    const engine = {
        isWebGPU: true,
        supportsUniformBuffers: true,
        frameId: 0,
        _features: { trackUbosInFrame: true, checkUbosContentBeforeUpload: true, uniformBufferHardCheckMatrix: false },
        _uniformBuffers: [],
        _storageBuffers: [],
        _releaseBuffer: () => true,
        createStorageBuffer: (size: number) => new TestBuffer(size),
        createUniformBuffer: (data: Float32Array) => {
            const buffer = new TestBuffer(data.byteLength);
            uploads.set(buffer.underlyingResource, Float32Array.from(data));
            return buffer;
        },
        updateUniformBuffer: (buffer: DataBuffer, data: Float32Array) => uploads.set(buffer.underlyingResource, Float32Array.from(data)),
        computeDispatch: (effect: { name: string }, context: WebGPUComputeContext, bindings: any, _x: number, _y: number, _z: number, mapping: any) => {
            dispatched.push(effect.name);
            context.bindGroupsToPass(pass, bindings, pipeline, mapping);
            dispatches.push({ shader: effect.name, bound: groupOnPass, uniforms: Float32Array.from(uploads.get(groupOnPass.params)!) });
        },
    };
    const createShader = (name: string) =>
        Object.assign(Object.create(ComputeShader.prototype) as ComputeShader, {
            name,
            _engine: engine,
            _effect: { name },
            _bindings: {},
            _samplers: {},
            _contextIsDirty: false,
            _context: new WebGPUComputeContext(device, {} as WebGPUCacheSampler),
            _options: { bindingsMapping: Mapping },
            isReady: () => true,
        });
    const uBuffer = new UniformBuffer(engine as any);
    uBuffer.addUniform("invViewProjMatrix", 16);
    uBuffer.addUniform("invViewMatrix", 16);
    uBuffer.addUniform("startVertexIndex", 1);
    uBuffer.addUniform("step", 1);
    uBuffer.addUniform("tesselation", 1);
    uBuffer.addUniform("orthoMin", 3);
    uBuffer.addUniform("orthoMax", 3);
    uBuffer.update();
    const light = createLight(new Vector3(0, 10, 0));
    const generator = createGenerator(light);
    const shadowMap = generator.shadowMap;
    const volume = Object.assign(Object.create(LightingVolume.prototype) as LightingVolume, {
        _name: "volume",
        _engine: engine,
        _mesh: { isReady: () => true, setIndices: () => {}, setVerticesBuffer: () => {} },
        _uBuffer: uBuffer,
        _buildFullVolume: true,
        _cs: createShader("farPlane"),
        _cs2: createShader("otherPlanes"),
        _light: light,
        _shadowGenerator: generator,
        _currentShadowDepthTexture: null,
        _currentParamsBuffer: null,
        _currentLightDirection: new Vector3(),
        _currentViewMatrix: Matrix.Zero(),
        _currentOrthoMin: new Vector3(),
        _currentOrthoMax: new Vector3(),
        _geometryDirty: true,
        _needFullUpdateUBO: true,
        _numFrames: 0,
        _firstUpdate: true,
        _frequency: 1,
        _indices: [],
    });
    volume.tesselation = 64;
    const task = Object.assign(Object.create(FrameGraphLightingVolumeTask.prototype) as FrameGraphLightingVolumeTask, { lightingVolume: volume });
    const isTaskReady = () => task.isReady();
    const ready = () => expect(isTaskReady()).toBe(true);
    const execute = () => volume.update();
    const nextFrame = () => void engine.frameId++;
    return { volume, uBuffer, shadowMap, light, createBindGroup, dispatched, dispatches, isTaskReady, ready, execute, nextFrame };
}

type Volume = ReturnType<typeof setup>;

interface IStep {
    // What the caller does in this cycle before the bind groups are counted.
    run: (v: Volume) => void;
    // Bind groups created by the two shaders during the cycle.
    groups: number;
    // Shaders dispatched during the cycle.
    dispatched: string[];
}

// One frame: the readiness check of the task, then its execution.
const Cycle = (v: Volume) => {
    v.nextFrame();
    v.ready();
    v.execute();
};
const First: IStep = { run: Cycle, groups: 2, dispatched: ["otherPlanes", "farPlane"] };
const Unchanged: IStep = { run: Cycle, groups: 0, dispatched: ["farPlane"] };
// The side planes are updated with the bind group they already have.
const SidePlanesOnly: Omit<IStep, "run"> = { groups: 0, dispatched: ["otherPlanes", "farPlane"] };

const Cases: { name: string; steps: IStep[] }[] = [
    { name: "ready/execute cycles with unchanged bindings", steps: [First, Unchanged, Unchanged, Unchanged] },
    {
        name: "several readiness checks before each execution",
        steps: [
            {
                ...First,
                run: (v) => {
                    v.ready();
                    v.ready();
                    v.execute();
                },
            },
            {
                ...Unchanged,
                run: (v) => {
                    v.nextFrame();
                    v.ready();
                    v.ready();
                    v.ready();
                    v.execute();
                },
            },
        ],
    },
    {
        name: "one readiness check, then executions only",
        steps: [
            First,
            ...[Unchanged, Unchanged].map((step) => ({
                ...step,
                run: (v: Volume) => {
                    v.nextFrame();
                    v.execute();
                },
            })),
        ],
    },
    {
        name: "a new shadow map between two cycles",
        steps: [
            First,
            Unchanged,
            {
                ...First,
                run: (v) => {
                    v.shadowMap.depthStencilTexture = { _hardwareTexture: { view: {} } };
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
    {
        name: "another shadow generator between two cycles",
        steps: [
            First,
            Unchanged,
            {
                ...First,
                run: (v) => {
                    v.volume.shadowGenerator = createGenerator(v.light) as unknown as ShadowGenerator;
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
    {
        name: "a new storage buffer between two cycles",
        steps: [
            First,
            Unchanged,
            {
                ...First,
                run: (v) => {
                    v.volume.tesselation = 32;
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
    {
        name: "a new storage buffer between the readiness check and the execution",
        steps: [
            First,
            {
                ...First,
                run: (v) => {
                    v.nextFrame();
                    v.ready();
                    v.volume.tesselation = 32;
                    v.execute();
                },
            },
            Unchanged,
        ],
    },
    {
        name: "a light direction change",
        steps: [
            First,
            Unchanged,
            {
                ...SidePlanesOnly,
                run: (v) => {
                    v.light.direction.set(1, -1, 0);
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
    {
        name: "a light translation",
        steps: [
            First,
            Unchanged,
            {
                ...SidePlanesOnly,
                run: (v) => {
                    v.light.position.x += 5;
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
    {
        name: "new orthographic bounds",
        steps: [
            First,
            Unchanged,
            {
                ...SidePlanesOnly,
                run: (v) => {
                    v.light.orthoRight = 4;
                    Cycle(v);
                },
            },
            Unchanged,
            {
                ...SidePlanesOnly,
                run: (v) => {
                    v.light.shadowMinZ = 2;
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
    {
        name: "a second execution in a frame, which moves the uniform buffer to another GPU buffer",
        steps: [
            First,
            Unchanged,
            // The far plane gets one group for the second GPU buffer.
            { run: (v) => v.execute(), groups: 1, dispatched: ["farPlane"] },
            // The group of the first buffer comes from the full rebuild for the initial bindings, which retains no signature: it is built once more.
            { ...Unchanged, groups: 1 },
            // Both signatures are now retained: returning to either buffer reuses its group.
            { run: (v) => v.execute(), groups: 0, dispatched: ["farPlane"] },
            Unchanged,
            { run: (v) => v.execute(), groups: 0, dispatched: ["farPlane"] },
        ],
    },
    {
        name: "a second execution in a frame that moves the light, then frames that alternate both GPU buffers",
        steps: [
            First,
            // The side planes are computed with the second GPU buffer: each shader gets one group for it.
            {
                run: (v) => {
                    v.light.position.x += 5;
                    v.execute();
                },
                groups: 2,
                dispatched: ["otherPlanes", "farPlane"],
            },
            // Back to the first GPU buffer: the far plane builds its group once more, as above.
            { ...Unchanged, groups: 1 },
            { ...SidePlanesOnly, run: (v) => ((v.light.position.x -= 5), v.execute()) },
            // The side planes return to the first GPU buffer, whose group came from the full rebuild: it is built once more.
            { ...SidePlanesOnly, groups: 1, run: (v) => ((v.light.position.x += 5), Cycle(v)) },
            // From now on, both shaders reuse a group for either GPU buffer.
            { ...SidePlanesOnly, run: (v) => ((v.light.position.x -= 5), v.execute()) },
            { ...SidePlanesOnly, run: (v) => ((v.light.position.x += 5), Cycle(v)) },
            { run: (v) => v.execute(), groups: 0, dispatched: ["farPlane"] },
        ],
    },
    {
        name: "leaving fast mode and entering it again",
        steps: [
            First,
            Unchanged,
            {
                // Entering fast mode asks for a context check and a geometry update. The bindings are unchanged, so no group is created.
                ...SidePlanesOnly,
                run: (v) => {
                    v.volume._setComputeShaderFastMode(false);
                    Cycle(v);
                },
            },
            Unchanged,
        ],
    },
];

describe("LightingVolume compute fast mode", () => {
    it.each(Cases)("creates bind groups only when a binding changes: $name", ({ steps }) => {
        const v = setup();
        const groups: number[] = [];
        const dispatched: string[][] = [];
        for (const step of steps) {
            v.createBindGroup.mockClear();
            v.dispatched.length = 0;
            step.run(v);
            groups.push(v.createBindGroup.mock.calls.length);
            dispatched.push([...v.dispatched]);
        }
        expect(groups).toEqual(steps.map((step) => step.groups));
        expect(dispatched).toEqual(steps.map((step) => step.dispatched));
    });

    it("leaves fast mode without asking for a rebuild", () => {
        const v = setup();
        Cycle(v);
        v.volume._setComputeShaderFastMode(false);
        for (const shader of [v.volume["_cs"]!, v.volume["_cs2"]!]) {
            expect(shader.fastMode).toBe(false);
            expect(shader.triggerContextRebuild).toBe(false);
        }
    });
});

// What the dispatches of the volume must run with, read from the sources of the volume and not from its own bookkeeping.
function expectedInputs(v: Volume) {
    const generator = v.volume.shadowGenerator as unknown as Generator;
    const light = generator.getLight();
    return {
        shadowMap: generator.shadowMap.depthStencilTexture._hardwareTexture.view,
        params: v.uBuffer.getBuffer()!.underlyingResource,
        positions: v.volume["_storageBuffer"]!.getBuffer().underlyingResource,
        invViewMatrix: Array.from(Float32Array.from(generator.viewMatrix.clone().invert().asArray())),
        orthoMin: [light.orthoLeft, light.orthoBottom, light.shadowMinZ ?? Constants.ShadowMinZ],
        orthoMax: [light.orthoRight, light.orthoTop, light.shadowMaxZ ?? Constants.ShadowMaxZ],
    };
}

function uniform(v: Volume, dispatch: IDispatch, name: string, size: number) {
    const location = (v.uBuffer as any)._uniformLocations[name] as number;
    return Array.from(dispatch.uniforms.subarray(location, location + size));
}

// The volume is current when every dispatch of the last execution ran with the current GPU resources,
// and the side planes were last computed from the current shadow view and orthographic bounds.
function expectVolumeIsCurrent(v: Volume, executionStart: number) {
    const expected = expectedInputs(v);
    const resources = { shadowMap: expected.shadowMap, params: expected.params, positions: expected.positions };
    for (let i = executionStart; i < v.dispatches.length; ++i) {
        const dispatch = v.dispatches[i];
        expect(dispatch.bound, dispatch.shader).toEqual(resources);
        expect(dispatch.bound.shadowMap, dispatch.shader).toBe(expected.shadowMap);
        expect(dispatch.bound.params, dispatch.shader).toBe(expected.params);
        expect(dispatch.bound.positions, dispatch.shader).toBe(expected.positions);
    }
    let sidePlanes: IDispatch | undefined;
    for (const dispatch of v.dispatches) {
        // A new vertex buffer has no side planes until they are computed into it.
        if (dispatch.shader === "otherPlanes" && dispatch.bound.positions === expected.positions) {
            sidePlanes = dispatch;
        }
    }
    expect(sidePlanes).toBeDefined();
    expect(uniform(v, sidePlanes!, "invViewMatrix", 16)).toEqual(expected.invViewMatrix);
    expect(uniform(v, sidePlanes!, "orthoMin", 3)).toEqual(expected.orthoMin);
    expect(uniform(v, sidePlanes!, "orthoMax", 3)).toEqual(expected.orthoMax);
}

const SetGenerator = (v: Volume, position: Vector3) => {
    const generator = createGenerator(createLight(position));
    v.volume.shadowGenerator = generator as unknown as ShadowGenerator;
    return generator;
};

// Each change is made between two executions. `sameFrame` executes again in the frame of the previous step.
const Changes: { name: string; steps: { change?: (v: Volume) => void; sameFrame?: boolean }[] }[] = [
    { name: "nothing", steps: [{}, {}] },
    { name: "a different shadow generator assigned through the setter", steps: [{ change: (v) => SetGenerator(v, new Vector3(0, 10, 0)) }, {}] },
    { name: "a different shadow generator with a light somewhere else", steps: [{ change: (v) => SetGenerator(v, new Vector3(7, 10, 3)) }, {}] },
    {
        name: "a different shadow generator, then the first one again",
        steps: [
            {
                change: (v) => {
                    const first = v.volume.shadowGenerator;
                    SetGenerator(v, new Vector3(7, 10, 3));
                    v.execute();
                    v.nextFrame();
                    v.volume.shadowGenerator = first;
                },
            },
            {},
        ],
    },
    {
        name: "a different shadow generator whose shadow map is created later",
        steps: [
            {
                change: (v) => {
                    const generator = SetGenerator(v, new Vector3(7, 10, 3));
                    const depthStencilTexture = generator.shadowMap.depthStencilTexture;
                    generator.shadowMap.depthStencilTexture = undefined as any;
                    v.volume.shadowGenerator = generator as unknown as ShadowGenerator;
                    generator.shadowMap.depthStencilTexture = depthStencilTexture;
                },
            },
            {},
        ],
    },
    { name: "a new shadow map on the same generator", steps: [{ change: (v) => (v.shadowMap.depthStencilTexture = { _hardwareTexture: { view: {} } }) }, {}] },
    {
        name: "a light translation",
        steps: [{ change: (v) => v.light.position.addInPlaceFromFloats(5, 0, -2) }, {}, { change: (v) => v.light.position.addInPlaceFromFloats(-5, 0, 2) }],
    },
    { name: "a light direction change", steps: [{ change: (v) => v.light.direction.set(1, -1, 0) }, {}] },
    { name: "new orthographic bounds", steps: [{ change: (v) => (v.light.orthoLeft = -6) }, { change: (v) => (v.light.orthoTop = 3) }, {}] },
    { name: "new shadow depth bounds", steps: [{ change: (v) => (v.light.shadowMinZ = 2) }, { change: (v) => (v.light.shadowMaxZ = 50) }, {}] },
    { name: "a second execution in a frame, then the next frame", steps: [{ sameFrame: true }, {}, {}] },
    { name: "three executions in a frame, then two in the next", steps: [{ sameFrame: true }, { sameFrame: true }, {}, { sameFrame: true }, {}] },
    {
        name: "a light translation between two executions of a frame",
        steps: [{ sameFrame: true, change: (v) => v.light.position.addInPlaceFromFloats(5, 0, 0) }, {}, {}],
    },
    {
        name: "a different shadow generator between two executions of a frame",
        steps: [{ sameFrame: true, change: (v) => SetGenerator(v, new Vector3(7, 10, 3)) }, {}, {}],
    },
    { name: "a new vertex buffer", steps: [{ change: (v) => (v.volume.tesselation = 32) }, {}] },
    {
        name: "a light translation while fast mode is off",
        steps: [
            {
                change: (v) => {
                    v.volume._setComputeShaderFastMode(false);
                    v.light.position.addInPlaceFromFloats(5, 0, 0);
                },
            },
            { change: (v) => v.light.position.addInPlaceFromFloats(5, 0, 0) },
        ],
    },
];

// A graph asks its tasks for their readiness while it is built, then executes them without asking again.
// `warmUp` is the number of readiness checks before the changes, `readyEachCycle` keeps one before every execution.
const Callers = [
    { caller: "a readiness check before each execution", warmUp: 2, readyEachCycle: true },
    { caller: "one readiness check, then executions only", warmUp: 1, readyEachCycle: false },
    { caller: "two readiness checks, then executions only", warmUp: 2, readyEachCycle: false },
];

describe("LightingVolume compute inputs", () => {
    describe.each(Callers)("with $caller", ({ warmUp, readyEachCycle }) => {
        it.each(Changes)("runs every dispatch with the current resources and side planes after: $name", ({ steps }) => {
            const v = setup();
            for (let i = 0; i < 2; ++i) {
                v.nextFrame();
                if (i < warmUp) {
                    v.ready();
                }
                v.execute();
            }
            expect(v.dispatched[v.dispatched.length - 1]).toBe("farPlane");
            expectVolumeIsCurrent(v, v.dispatches.length - 1);
            for (const step of steps) {
                step.change?.(v);
                if (!step.sameFrame) {
                    v.nextFrame();
                }
                if (readyEachCycle) {
                    v.ready();
                }
                const executionStart = v.dispatches.length;
                v.execute();
                expect(v.dispatched[v.dispatched.length - 1]).toBe("farPlane");
                expect(v.dispatches.length).toBeGreaterThan(executionStart);
                expectVolumeIsCurrent(v, executionStart);
            }
        });
    });

    it("binds the other GPU buffer of the uniform buffer for a second execution in a frame, and the first one in the next frame", () => {
        const v = setup();
        Cycle(v);
        const first = v.uBuffer.getBuffer();
        v.execute();
        const second = v.uBuffer.getBuffer();
        expect(second).not.toBe(first);
        expect(v.dispatches[v.dispatches.length - 1].bound.params).toBe(second!.underlyingResource);
        v.nextFrame();
        v.execute();
        expect(v.uBuffer.getBuffer()).toBe(first);
        expect(v.dispatches[v.dispatches.length - 1].bound.params).toBe(first!.underlyingResource);
    });
});

// Shaders that are still compiling when the volume is first executed, made ready one at a time or together.
const Warmups: { order: string; stages: ("farPlane" | "otherPlanes")[][] }[] = [
    { order: "both shaders together", stages: [["farPlane", "otherPlanes"]] },
    { order: "the side planes shader first", stages: [["otherPlanes"], ["farPlane"]] },
    { order: "the far plane shader first", stages: [["farPlane"], ["otherPlanes"]] },
];

// The volume executed every frame without a frame graph, or by a frame graph task that asks for readiness every frame.
const ColdCallers = [
    { caller: "update calls", askTask: false },
    { caller: "a task asked for readiness each frame", askTask: true },
];

describe("LightingVolume with compute shaders not ready yet", () => {
    describe.each(ColdCallers)("driven by $caller", ({ askTask }) => {
        it.each(Warmups.flatMap((warmup) => [1, 2, 0].map((frequency) => ({ ...warmup, frequency }))))(
            "computes the side planes once the shaders are ready, with unchanged shadow inputs: $order, frequency $frequency",
            ({ stages, frequency }) => {
                const v = setup();
                v.volume.frequency = frequency;
                const isReady = { farPlane: false, otherPlanes: false };
                v.volume["_cs"]!.isReady = () => isReady.farPlane;
                v.volume["_cs2"]!.isReady = () => isReady.otherPlanes;
                const frame = () => {
                    v.nextFrame();
                    if (askTask) {
                        v.isTaskReady();
                    }
                    v.execute();
                };

                for (let i = 0; i < 3; ++i) {
                    frame();
                }
                expect(v.dispatched).toEqual([]);

                for (const stage of stages) {
                    for (const shader of stage) {
                        isReady[shader] = true;
                    }
                    frame();
                }
                // The side planes ran once their shader was ready, and the last execution ended with the far plane.
                expect(v.dispatched).toContain("otherPlanes");
                expect(v.dispatched[v.dispatched.length - 1]).toBe("farPlane");
                expectVolumeIsCurrent(v, v.dispatches.length - 1);
                expect(v.createBindGroup).toHaveBeenCalledTimes(2);

                // Later frames do what a warm volume does: the far plane at the requested frequency, with its group.
                v.createBindGroup.mockClear();
                v.dispatched.length = 0;
                for (let i = 0; i < 4; ++i) {
                    frame();
                }
                expect(v.dispatched).toEqual(frequency === 0 ? [] : Array(4 / frequency).fill("farPlane"));
                expect(v.createBindGroup).not.toHaveBeenCalled();
            }
        );

        // The far plane shader is ready long before the side planes one. Only a frequency of 1 asks for a far plane on every update;
        // otherwise the retries of the initial update must not submit it again and again while the side planes wait.
        it.each([
            { frequency: 0, farPlanes: 1 },
            { frequency: 2, farPlanes: 1 },
            { frequency: 1, farPlanes: 5 },
        ])("submits the far plane $farPlanes time(s) while the side planes shader compiles, frequency $frequency", ({ frequency, farPlanes }) => {
            const v = setup();
            v.volume.frequency = frequency;
            let sidePlanesReady = false;
            v.volume["_cs2"]!.isReady = () => sidePlanesReady;
            const frame = () => {
                v.nextFrame();
                if (askTask) {
                    v.isTaskReady();
                }
                v.execute();
            };

            for (let i = 0; i < 4; ++i) {
                frame();
            }
            sidePlanesReady = true;
            frame();

            expect(v.dispatched.filter((shader) => shader === "otherPlanes")).toHaveLength(1);
            expect(v.dispatched.filter((shader) => shader === "farPlane")).toHaveLength(farPlanes);
            // The initial update ends with both planes computed from the same inputs.
            expect(v.dispatched.slice(-2)).toEqual(["otherPlanes", "farPlane"]);
            expectVolumeIsCurrent(v, v.dispatches.length - 1);
            expect(v.volume.firstUpdate).toBe(false);

            // A one-shot volume is then done; the others go on at their frequency.
            v.dispatched.length = 0;
            for (let i = 0; i < 4; ++i) {
                frame();
            }
            expect(v.dispatched).toEqual(frequency === 0 ? [] : Array(4 / frequency).fill("farPlane"));
        });
    });

    // Without a task asking for readiness, only update() starts the shaders: the first cold update starts both, even when it
    // holds the far plane back, so that the far plane does not compile only after the side planes did.
    it.each([
        { frequency: 0, farPlanes: 1 },
        { frequency: 2, farPlanes: 1 },
        { frequency: 1, farPlanes: 4 },
    ])("starts both shaders on the first cold update and submits the far plane $farPlanes time(s), frequency $frequency", ({ frequency, farPlanes }) => {
        const v = setup();
        v.volume.frequency = frequency;
        const isReady = { farPlane: false, otherPlanes: false };
        const started = { farPlane: 0, otherPlanes: 0 };
        for (const [shader, cs] of [
            ["farPlane", v.volume["_cs"]!],
            ["otherPlanes", v.volume["_cs2"]!],
        ] as const) {
            cs.isReady = () => {
                // Asking a compute shader for readiness is what creates (and starts compiling) its effect.
                started[shader]++;
                return isReady[shader];
            };
        }
        const frame = () => {
            v.nextFrame();
            v.execute();
        };

        frame();
        expect({ farPlane: started.farPlane > 0, otherPlanes: started.otherPlanes > 0 }).toEqual({ farPlane: true, otherPlanes: true });
        expect(v.dispatched).toEqual([]);

        // The far plane compiles first; the side planes are still compiling.
        isReady.farPlane = true;
        const farPlaneStarts = started.farPlane;
        for (let i = 0; i < 3; ++i) {
            frame();
        }
        expect(v.dispatched).toEqual(frequency === 1 ? ["farPlane", "farPlane", "farPlane"] : []);
        // A far plane held back was asked to prepare once, by the first cold update: the retries do not ask again.
        // At frequency 1, each retry submits it, and the dispatch checks its readiness.
        expect(farPlaneStarts).toBe(1);
        expect(started.farPlane - farPlaneStarts).toBe(frequency === 1 ? 3 : 0);

        isReady.otherPlanes = true;
        frame();
        expect(v.dispatched.slice(-2)).toEqual(["otherPlanes", "farPlane"]);
        expect(v.dispatched.filter((shader) => shader === "farPlane")).toHaveLength(farPlanes);
        expectVolumeIsCurrent(v, v.dispatches.length - 1);
        expect(v.volume.firstUpdate).toBe(false);
    });
});

describe("LightingVolume without compute shaders", () => {
    it("moves the side planes with the light", async () => {
        const tesselation = 2;
        const mapSize = 4;
        const light = createLight(new Vector3(0, 10, 0));
        const generator = { ...createGenerator(light), mapSize };
        // As a mesh does, keep the array it is given: the volume updates it in place.
        let vertices = new Float32Array(0);
        const volume = Object.assign(Object.create(LightingVolume.prototype) as LightingVolume, {
            _name: "volume",
            _engine: { isWebGPU: false, updateTextureSamplingMode: () => {}, updateTextureComparisonFunction: () => {} },
            _mesh: { setIndices: () => {}, getVerticesData: () => vertices, setVerticesData: (_kind: string, data: Float32Array) => (vertices = data) },
            _copyTexture: { copy: () => {} },
            _fallbackTexture: { readPixels: async () => new Float32Array(mapSize * mapSize * 4) },
            _depthCopy: {},
            _buildFullVolume: true,
            _light: light,
            _shadowGenerator: generator,
            _currentLightDirection: new Vector3(),
            _currentViewMatrix: Matrix.Zero(),
            _currentOrthoMin: new Vector3(),
            _currentOrthoMax: new Vector3(),
            _geometryDirty: true,
            _readPixelPromise: null,
            _readPixelAbortController: null,
            _numFrames: 0,
            _firstUpdate: true,
            _frequency: 1,
            _indices: [],
        });
        generator.getTransformMatrix();
        volume.tesselation = tesselation;

        // First vertex of the right face: a corner of the orthographic bounds, in world space.
        const corner = () => {
            const expected = Vector3.TransformCoordinates(
                new Vector3(light.orthoRight, light.orthoBottom, light.shadowMinZ ?? Constants.ShadowMinZ),
                generator.viewMatrix.clone().invert()
            );
            return Array.from(Float32Array.from(expected.asArray()));
        };
        const update = async () => {
            volume.update();
            await vi.waitFor(() => expect(volume["_readPixelPromise"]).toBeNull());
        };

        await update();
        expect(Array.from(vertices.subarray(0, 3))).toEqual(corner());

        light.position.addInPlaceFromFloats(5, 0, -2);
        await update();
        expect(Array.from(vertices.subarray(0, 3))).toEqual(corner());

        light.orthoRight = 4;
        await update();
        expect(Array.from(vertices.subarray(0, 3))).toEqual(corner());
    });
});
