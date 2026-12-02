import { describe, expect, it, vi } from "vitest";
import { DataBuffer } from "core/Buffers/dataBuffer";
import { ComputeShader } from "core/Compute/computeShader.pure";
import { WebGPUComputeContext } from "core/Engines/WebGPU/webgpuComputeContext";
import { type WebGPUCacheSampler } from "core/Engines/WebGPU/webgpuCacheSampler";
import { FrameGraphLightingVolumeTask } from "core/FrameGraph/Tasks/Misc/lightingVolumeTask";
import { LightingVolume } from "core/Lights/lightingVolume.pure";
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

// A lighting volume driven through its frame graph task, with real compute shaders and compute contexts on a mocked device.
function setup() {
    const createBindGroup = vi.fn(() => ({}));
    const device = { createBindGroup } as unknown as GPUDevice;
    const pipeline = { getBindGroupLayout: () => ({}) } as unknown as GPUComputePipeline;
    const pass = { setBindGroup: () => {} } as unknown as GPUComputePassEncoder;
    const dispatched: string[] = [];
    const engine = {
        isWebGPU: true,
        _storageBuffers: [],
        _releaseBuffer: () => true,
        createStorageBuffer: (size: number) => new TestBuffer(size),
        computeDispatch: (effect: { name: string }, context: WebGPUComputeContext, bindings: any, _x: number, _y: number, _z: number, mapping: any) => {
            dispatched.push(effect.name);
            context.bindGroupsToPass(pass, bindings, pipeline, mapping);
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
    const shadowMap = { depthStencilTexture: { _hardwareTexture: { view: {} } } };
    const light = { direction: new Vector3(0, -1, 0), position: new Vector3(0, 10, 0), orthoLeft: -1, orthoRight: 1, orthoBottom: -1, orthoTop: 1 };
    const paramsBuffer = new TestBuffer(256);
    const volume = Object.assign(Object.create(LightingVolume.prototype) as LightingVolume, {
        _name: "volume",
        _engine: engine,
        _mesh: { isReady: () => true, setIndices: () => {}, setVerticesBuffer: () => {} },
        _uBuffer: { getBuffer: () => paramsBuffer, update: () => {}, updateMatrix: () => {}, updateUInt: () => {}, updateFloat: () => {}, updateVector3: () => {} },
        _buildFullVolume: true,
        _cs: createShader("farPlane"),
        _cs2: createShader("otherPlanes"),
        _light: light,
        _shadowGenerator: { getTransformMatrix: () => Matrix.Identity(), getShadowMap: () => shadowMap, viewMatrix: Matrix.Identity(), mapSize: 128 },
        _currentShadowDepthTexture: null,
        _currentLightDirection: new Vector3(),
        _needFullUpdateUBO: true,
        _numFrames: 0,
        _firstUpdate: true,
        _frequency: 1,
        _indices: [],
    });
    volume.tesselation = 64;
    const task = Object.assign(Object.create(FrameGraphLightingVolumeTask.prototype) as FrameGraphLightingVolumeTask, { lightingVolume: volume });
    const ready = () => expect(task.isReady()).toBe(true);
    const execute = () => volume.update();
    return { volume, shadowMap, light, createBindGroup, dispatched, ready, execute };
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

const Cycle = (v: Volume) => {
    v.ready();
    v.execute();
};
const First: IStep = { run: Cycle, groups: 2, dispatched: ["otherPlanes", "farPlane"] };
const Unchanged: IStep = { run: Cycle, groups: 0, dispatched: ["farPlane"] };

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
                    v.ready();
                    v.ready();
                    v.ready();
                    v.execute();
                },
            },
        ],
    },
    { name: "one readiness check, then executions only", steps: [First, { ...Unchanged, run: (v) => v.execute() }, { ...Unchanged, run: (v) => v.execute() }] },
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
                run: (v) => {
                    v.light.direction.set(1, -1, 0);
                    Cycle(v);
                },
                groups: 0,
                dispatched: ["otherPlanes", "farPlane"],
            },
            Unchanged,
        ],
    },
    {
        name: "leaving fast mode and entering it again",
        steps: [
            First,
            Unchanged,
            {
                // Entering fast mode asks for a context check and a geometry update. The bindings are unchanged, so no group is created.
                run: (v) => {
                    v.volume._setComputeShaderFastMode(false);
                    Cycle(v);
                },
                groups: 0,
                dispatched: ["otherPlanes", "farPlane"],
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
