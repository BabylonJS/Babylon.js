import { Logger } from "../Misc/logger";
import { type Nullable, type FloatArray } from "../types";
import { type IMatrixLike, type IVector3Like, type IVector4Like, type IColor3Like, type IColor4Like } from "../Maths/math.like";
import { type Effect } from "./effect";
import { type ThinTexture } from "../Materials/Textures/thinTexture";
import { type DataBuffer } from "../Buffers/dataBuffer";
import { type InternalTexture } from "./Textures/internalTexture";
import { Tools } from "../Misc/tools.pure";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { type WebGPUDrawContext } from "../Engines/WebGPU/webgpuDrawContext";

/**
 * Uniform buffer objects.
 *
 * Handles blocks of uniform on the GPU.
 *
 * If WebGL 2 is not available, this class falls back on traditional setUniformXXX calls.
 *
 * For more information, please refer to :
 * https://www.khronos.org/opengl/wiki/Uniform_Buffer_Object
 */
export class UniformBuffer {
    private _engine: AbstractEngine;
    private _buffer: Nullable<DataBuffer>;
    private _buffers: Array<[DataBuffer, Float32Array | undefined]>;
    private _bufferWordViews: Array<Uint32Array | undefined>;
    private _bufferIndex: number;
    private _bufferUpdatedLastFrame: boolean;
    private _createBufferOnWrite: boolean;
    private _data: number[];
    private _bufferData: Float32Array;
    // Word view of _bufferData: integer uniforms are staged and compared through it, so their bit patterns are kept exactly
    private _bufferDataUInt32: Uint32Array;
    private _dynamic: boolean;
    private _uniformLocations: { [key: string]: number };
    private _uniformSizes: { [key: string]: number };
    private _uniformArraySizes: { [key: string]: { strideSize: number; arraySize: number } };
    private _uniformNames: string[] = [];
    private _uniformLocationPointer: number;
    private _needSync: boolean;
    private _noUBO: boolean;
    private _currentEffect: Effect;
    private _currentEffectName: string;
    private _name: string;
    private _currentFrameId: number;
    private _trackUBOsInFrame: boolean;
    // Owner-keyed slots (trackUBOsInFrame only): draw context -> index in _buffers, last frame each slot was flushed in,
    // number of live owners, and slots no longer owned (released by a disposed context, or created for a same-frame overflow)
    private _slotByOwner: WeakMap<WebGPUDrawContext, number>;
    // Reverse registrations hold the backlink arrays, not their draw contexts. This allows
    // eager reciprocal teardown without making the weak owner keys strongly reachable.
    private _ownerListsBySlot: Map<number, UniformBuffer[]>;
    private _slotFrameId: number[];
    private _ownerCount: number;
    private _freeSlots: number[];
    // Generation of the staging data (_bufferData): bumped on every write that changes it. Each owner-keyed slot
    // remembers the generation it was last flushed with, so a draw whose values did not change since that flush
    // costs one integer compare instead of a full compare of the block against the slot's shadow.
    private _dataGeneration: number;
    private _slotGeneration: number[];

    // Pool for avoiding memory leaks
    private static _MAX_UNIFORM_SIZE = 256;
    private static _TempBuffer = new Float32Array(UniformBuffer._MAX_UNIFORM_SIZE);
    private static _TempBufferInt32View = new Int32Array(UniformBuffer._TempBuffer.buffer);
    private static _TempBufferUInt32View = new Uint32Array(UniformBuffer._TempBuffer.buffer);
    // Uint32 views of the staging data and the slots' CPU copies, created once per array, for the word compare
    private static _WordViews = new WeakMap<Float32Array, Uint32Array>();

    /**
     * Lambda to Update a 3x3 Matrix in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateMatrix3x3: (name: string, matrix: Float32Array) => void;

    /**
     * Lambda to Update a 2x2 Matrix in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateMatrix2x2: (name: string, matrix: Float32Array) => void;

    /**
     * Lambda to Update a single float in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateFloat: (name: string, x: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec2 of float in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateFloat2: (name: string, x: number, y: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec3 of float in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateFloat3: (name: string, x: number, y: number, z: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec4 of float in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateFloat4: (name: string, x: number, y: number, z: number, w: number, suffix?: string) => void;

    /**
     * Lambda to Update an array of float in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateFloatArray: (name: string, array: Float32Array, suffix?: string) => void;

    /**
     * Lambda to Update an array of number in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateArray: (name: string, array: number[]) => void;

    /**
     * Lambda to Update an array of number in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateIntArray: (name: string, array: Int32Array) => void;

    /**
     * Lambda to Update an array of number in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateUIntArray: (name: string, array: Uint32Array) => void;

    /**
     * Lambda to Update a 4x4 Matrix in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateMatrix: (name: string, mat: IMatrixLike) => void;

    /**
     * Lambda to Update an array of 4x4 Matrix in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateMatrices: (name: string, mat: Float32Array) => void;

    /**
     * Lambda to Update vec3 of float from a Vector in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateVector3: (name: string, vector: IVector3Like) => void;

    /**
     * Lambda to Update vec4 of float from a Vector in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateVector4: (name: string, vector: IVector4Like) => void;

    /**
     * Lambda to Update vec3 of float from a Color in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateColor3: (name: string, color: IColor3Like, suffix?: string) => void;

    /**
     * Lambda to Update vec4 of float from a Color in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateColor4: (name: string, color: IColor3Like, alpha: number, suffix?: string) => void;

    /**
     * Lambda to Update vec4 of float from a Color in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateDirectColor4: (name: string, color: IColor4Like, suffix?: string) => void;

    /**
     * Lambda to Update a int a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateInt: (name: string, x: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec2 of int in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateInt2: (name: string, x: number, y: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec3 of int in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateInt3: (name: string, x: number, y: number, z: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec4 of int in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateInt4: (name: string, x: number, y: number, z: number, w: number, suffix?: string) => void;

    /**
     * Lambda to Update a unsigned int a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateUInt: (name: string, x: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec2 of unsigned int in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateUInt2: (name: string, x: number, y: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec3 of unsigned int in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateUInt3: (name: string, x: number, y: number, z: number, suffix?: string) => void;

    /**
     * Lambda to Update a vec4 of unsigned int in a uniform buffer.
     * This is dynamic to allow compat with webgl 1 and 2.
     * You will need to pass the name of the uniform as well as the value.
     */
    public updateUInt4: (name: string, x: number, y: number, z: number, w: number, suffix?: string) => void;

    /**
     * Instantiates a new Uniform buffer objects.
     *
     * Handles blocks of uniform on the GPU.
     *
     * If WebGL 2 is not available, this class falls back on traditional setUniformXXX calls.
     *
     * For more information, please refer to :
     * @see https://www.khronos.org/opengl/wiki/Uniform_Buffer_Object
     * @param engine Define the engine the buffer is associated with
     * @param data Define the data contained in the buffer
     * @param dynamic Define if the buffer is updatable
     * @param name to assign to the buffer (debugging purpose)
     * @param forceNoUniformBuffer define that this object must not rely on UBO objects
     * @param trackUBOsInFrame define if the UBOs should be tracked in the frame (default: undefined - will use the value from Engine._features.trackUbosInFrame)
     */
    constructor(engine: AbstractEngine, data?: number[], dynamic = false, name?: string, forceNoUniformBuffer = false, trackUBOsInFrame?: boolean) {
        this._engine = engine;
        this._noUBO = !engine.supportsUniformBuffers || forceNoUniformBuffer;
        this._dynamic = dynamic;
        this._name = name ?? "no-name";

        this._data = data || [];

        this._uniformLocations = Object.create(null);
        this._uniformSizes = Object.create(null);
        this._uniformArraySizes = Object.create(null);
        this._uniformLocationPointer = 0;
        this._needSync = false;
        this._dataGeneration = 0;
        this._buffer = null;
        this._bufferData = undefined as any;
        this._bufferDataUInt32 = undefined as any;
        this._currentEffect = undefined as any;
        this._currentEffectName = "";

        const trackInFrame = (trackUBOsInFrame === undefined && this._engine._features.trackUbosInFrame) || trackUBOsInFrame === true;
        this._trackUBOsInFrame = trackInFrame;
        this._buffers = trackInFrame ? [] : (undefined as any);
        this._bufferWordViews = trackInFrame ? [] : (undefined as any);
        this._bufferIndex = -1;
        this._bufferUpdatedLastFrame = false;
        this._createBufferOnWrite = false;
        this._currentFrameId = 0;
        this._ownerListsBySlot = trackInFrame ? new Map() : (undefined as any);
        this._slotByOwner = trackInFrame ? new WeakMap() : (undefined as any);
        this._slotFrameId = trackInFrame ? [] : (undefined as any);
        this._ownerCount = 0;
        this._freeSlots = trackInFrame ? [] : (undefined as any);
        this._slotGeneration = trackInFrame ? [] : (undefined as any);

        if (this._noUBO) {
            this.updateMatrix3x3 = this._updateMatrix3x3ForEffect;
            this.updateMatrix2x2 = this._updateMatrix2x2ForEffect;
            this.updateFloat = this._updateFloatForEffect;
            this.updateFloat2 = this._updateFloat2ForEffect;
            this.updateFloat3 = this._updateFloat3ForEffect;
            this.updateFloat4 = this._updateFloat4ForEffect;
            this.updateFloatArray = this._updateFloatArrayForEffect;
            this.updateArray = this._updateArrayForEffect;
            this.updateIntArray = this._updateIntArrayForEffect;
            this.updateUIntArray = this._updateUIntArrayForEffect;
            this.updateMatrix = this._updateMatrixForEffect;
            this.updateMatrices = this._updateMatricesForEffect;
            this.updateVector3 = this._updateVector3ForEffect;
            this.updateVector4 = this._updateVector4ForEffect;
            this.updateColor3 = this._updateColor3ForEffect;
            this.updateColor4 = this._updateColor4ForEffect;
            this.updateDirectColor4 = this._updateDirectColor4ForEffect;
            this.updateInt = this._updateIntForEffect;
            this.updateInt2 = this._updateInt2ForEffect;
            this.updateInt3 = this._updateInt3ForEffect;
            this.updateInt4 = this._updateInt4ForEffect;
            this.updateUInt = this._updateUIntForEffect;
            this.updateUInt2 = this._updateUInt2ForEffect;
            this.updateUInt3 = this._updateUInt3ForEffect;
            this.updateUInt4 = this._updateUInt4ForEffect;
        } else {
            this._engine._uniformBuffers.push(this);

            this.updateMatrix3x3 = this._updateMatrix3x3ForUniform;
            this.updateMatrix2x2 = this._updateMatrix2x2ForUniform;
            this.updateFloat = this._updateFloatForUniform;
            this.updateFloat2 = this._updateFloat2ForUniform;
            this.updateFloat3 = this._updateFloat3ForUniform;
            this.updateFloat4 = this._updateFloat4ForUniform;
            this.updateFloatArray = this._updateFloatArrayForUniform;
            this.updateArray = this._updateArrayForUniform;
            this.updateIntArray = this._updateIntArrayForUniform;
            this.updateUIntArray = this._updateUIntArrayForUniform;
            this.updateMatrix = this._updateMatrixForUniform;
            this.updateMatrices = this._updateMatricesForUniform;
            this.updateVector3 = this._updateVector3ForUniform;
            this.updateVector4 = this._updateVector4ForUniform;
            this.updateColor3 = this._updateColor3ForUniform;
            this.updateColor4 = this._updateColor4ForUniform;
            this.updateDirectColor4 = this._updateDirectColor4ForUniform;
            this.updateInt = this._updateIntForUniform;
            this.updateInt2 = this._updateInt2ForUniform;
            this.updateInt3 = this._updateInt3ForUniform;
            this.updateInt4 = this._updateInt4ForUniform;
            this.updateUInt = this._updateUIntForUniform;
            this.updateUInt2 = this._updateUInt2ForUniform;
            this.updateUInt3 = this._updateUInt3ForUniform;
            this.updateUInt4 = this._updateUInt4ForUniform;
        }
    }

    /**
     * Indicates if the buffer is using the WebGL2 UBO implementation,
     * or just falling back on setUniformXXX calls.
     */
    public get useUbo(): boolean {
        return !this._noUBO;
    }

    /**
     * Checks that every uniform of another buffer has the same offset, size and shape in this one (an array has the same element
     * size and length: a float[2] and a vec4[2] take the same padded size), so that this buffer can be bound to an effect compiled
     * for the layout of the other one. The buffer does not know the scalar type of a uniform (float or int). A buffer created from
     * packed data has no named uniforms: only its size can be checked
     * @param other the buffer whose layout the effect was compiled for
     * @returns true if this buffer can be bound in place of the other one
     * @internal
     */
    public _hasCompatibleLayout(other: UniformBuffer): boolean {
        if (!this._uniformNames.length) {
            return (this._bufferData?.length ?? this._data.length) >= (other._bufferData?.length ?? other._data.length);
        }
        for (const name in other._uniformLocations) {
            const arraySizes = this._uniformArraySizes[name];
            const otherArraySizes = other._uniformArraySizes[name];
            if (
                this._uniformLocations[name] !== other._uniformLocations[name] ||
                this._uniformSizes[name] !== other._uniformSizes[name] ||
                arraySizes?.strideSize !== otherArraySizes?.strideSize ||
                arraySizes?.arraySize !== otherArraySizes?.arraySize
            ) {
                return false;
            }
        }
        return true;
    }

    /**
     * Indicates if the WebGL underlying uniform buffer is in sync
     * with the javascript cache data.
     */
    public get isSync(): boolean {
        return !this._needSync;
    }

    /**
     * Indicates if the WebGL underlying uniform buffer is dynamic.
     * Also, a dynamic UniformBuffer will disable cache verification and always
     * update the underlying WebGL uniform buffer to the GPU.
     * @returns if Dynamic, otherwise false
     */
    public isDynamic(): boolean {
        return this._dynamic;
    }

    /**
     * The data cache on JS side.
     * @returns the underlying data as a float array
     */
    public getData(): Float32Array {
        return this._bufferData;
    }

    /**
     * The underlying WebGL Uniform buffer.
     * @returns the webgl buffer
     */
    public getBuffer(): Nullable<DataBuffer> {
        return this._buffer;
    }

    /**
     * The names of the uniforms in the buffer.
     * @returns an array of uniform names
     */
    public getUniformNames(): string[] {
        return this._uniformNames;
    }

    /**
     * std140 layout specifies how to align data within an UBO structure.
     * See https://khronos.org/registry/OpenGL/specs/gl/glspec45.core.pdf#page=159
     * for specs.
     * @param size
     */
    private _fillAlignment(size: number) {
        // This code has been simplified because we only use floats, vectors of 1, 2, 3, 4 components
        // and 4x4 matrices
        // TODO : change if other types are used

        let alignment;
        if (size <= 2) {
            alignment = size;
        } else {
            alignment = 4;
        }

        if (this._uniformLocationPointer % alignment !== 0) {
            const oldPointer = this._uniformLocationPointer;
            this._uniformLocationPointer += alignment - (this._uniformLocationPointer % alignment);
            const diff = this._uniformLocationPointer - oldPointer;

            for (let i = 0; i < diff; i++) {
                this._data.push(0);
            }
        }
    }

    /**
     * Adds an uniform in the buffer.
     * Warning : the subsequents calls of this function must be in the same order as declared in the shader
     * for the layout to be correct ! The addUniform function only handles types like float, vec2, vec3, vec4, mat4,
     * meaning size=1,2,3,4 or 16. It does not handle struct types.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param size Data size, or data directly.
     * @param arraySize The number of elements in the array, 0 if not an array.
     */
    public addUniform(name: string, size: number | number[], arraySize = 0) {
        if (arraySize > 0 && typeof size === "number") {
            // Keep track of stride for `updateFloatArray`
            this._uniformArraySizes[name] = { strideSize: size, arraySize };
        }

        if (this._uniformLocations[name] !== undefined) {
            // Already existing uniform
            return;
        }

        this._uniformNames.push(name);

        if (this._noUBO) {
            return;
        }

        // This function must be called in the order of the shader layout !
        // size can be the size of the uniform, or data directly
        let data;

        // std140 FTW...
        if (arraySize > 0) {
            if (size instanceof Array) {
                // eslint-disable-next-line no-throw-literal
                throw "addUniform should not be use with Array in UBO: " + name;
            }

            this._fillAlignment(4);

            if (size == 16) {
                size = size * arraySize;
            } else {
                const perElementPadding = 4 - size;
                const totalPadding = perElementPadding * arraySize;
                size = size * arraySize + totalPadding;
            }

            data = [];
            // Fill with zeros
            for (let i = 0; i < size; i++) {
                data.push(0);
            }
        } else {
            if (size instanceof Array) {
                data = size;
                size = data.length;
            } else {
                data = [];

                // Fill with zeros
                for (let i = 0; i < size; i++) {
                    data.push(0);
                }
            }
            this._fillAlignment(size);
        }

        this._uniformSizes[name] = size;
        this._uniformLocations[name] = this._uniformLocationPointer;
        this._uniformLocationPointer += size;

        for (let i = 0; i < size; i++) {
            this._data.push(data[i]);
        }

        this._needSync = true;
    }

    /**
     * Adds a Matrix 4x4 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param mat A 4x4 matrix.
     */
    public addMatrix(name: string, mat: IMatrixLike) {
        this.addUniform(name, Array.prototype.slice.call(mat.asArray()));
    }

    /**
     * Adds a vec2 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param x Define the x component value of the vec2
     * @param y Define the y component value of the vec2
     */
    public addFloat2(name: string, x: number, y: number) {
        const temp = [x, y];
        this.addUniform(name, temp);
    }

    /**
     * Adds a vec3 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param x Define the x component value of the vec3
     * @param y Define the y component value of the vec3
     * @param z Define the z component value of the vec3
     */
    public addFloat3(name: string, x: number, y: number, z: number) {
        const temp = [x, y, z];
        this.addUniform(name, temp);
    }

    /**
     * Adds a vec3 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param color Define the vec3 from a Color
     */
    public addColor3(name: string, color: IColor3Like) {
        const temp = [color.r, color.g, color.b];
        this.addUniform(name, temp);
    }

    /**
     * Adds a vec4 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param color Define the rgb components from a Color
     * @param alpha Define the a component of the vec4
     */
    public addColor4(name: string, color: IColor3Like, alpha: number) {
        const temp = [color.r, color.g, color.b, alpha];
        this.addUniform(name, temp);
    }

    /**
     * Adds a vec3 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     * @param vector Define the vec3 components from a Vector
     */
    public addVector3(name: string, vector: IVector3Like) {
        const temp = [vector.x, vector.y, vector.z];
        this.addUniform(name, temp);
    }

    /**
     * Adds a Matrix 3x3 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     */
    public addMatrix3x3(name: string) {
        this.addUniform(name, 12);
    }

    /**
     * Adds a Matrix 2x2 to the uniform buffer.
     * @param name Name of the uniform, as used in the uniform block in the shader.
     */
    public addMatrix2x2(name: string) {
        this.addUniform(name, 8);
    }

    /**
     * Effectively creates the WebGL Uniform Buffer, once layout is completed with `addUniform`.
     */
    public create(): void {
        if (this._noUBO) {
            return;
        }
        if (this._buffer) {
            return; // nothing to do
        }

        // See spec, alignment must be filled as a vec4
        this._fillAlignment(4);
        this._bufferData = new Float32Array(this._data);
        this._bufferDataUInt32 = new Uint32Array(this._bufferData.buffer, this._bufferData.byteOffset, this._bufferData.length);
        this._dataGeneration++;

        this._rebuild();

        this._needSync = true;
    }

    // The result of this method is used for debugging purpose, as part of the buffer name
    // It is meant to more easily know what this buffer is about when debugging
    // Some buffers can have a lot of uniforms (several dozens), so the method only returns the first 10 of them
    // (should be enough to understand what the buffer is for)
    private _getNamesDebug() {
        const names = [];
        let i = 0;
        for (const name in this._uniformLocations) {
            names.push(name);
            if (++i === 10) {
                break;
            }
        }
        return names.join(",");
    }

    /** @internal */
    public _rebuild(): void {
        if (this._noUBO || !this._bufferData) {
            return;
        }

        if (this._dynamic) {
            this._buffer = this._engine.createDynamicUniformBuffer(this._bufferData, this._name + "_UniformList:" + this._getNamesDebug());
        } else {
            this._buffer = this._engine.createUniformBuffer(this._bufferData, this._name + "_UniformList:" + this._getNamesDebug());
        }

        if (this._trackUBOsInFrame) {
            const shadow = this._engine._features.checkUbosContentBeforeUpload ? this._bufferData.slice() : undefined;
            this._buffers.push([this._buffer, shadow]);
            this._bufferWordViews.push(shadow ? new Uint32Array(shadow.buffer, shadow.byteOffset, shadow.length) : undefined);
            this._bufferIndex = this._buffers.length - 1;
            this._slotGeneration[this._bufferIndex] = this._dataGeneration;
            this._createBufferOnWrite = false;
        }
    }

    /** @internal */
    public _rebuildAfterContextLost(): void {
        if (this._trackUBOsInFrame) {
            this._buffers = [];
            this._bufferWordViews = [];
            this._currentFrameId = 0;
            this._resetOwnerSlots();
        }
        this._rebuild();
    }

    private _resetOwnerSlots(): void {
        if (this._ownerListsBySlot) {
            for (const list of this._ownerListsBySlot.values()) {
                this._removeOwnerBacklink(list);
            }
        }
        this._ownerListsBySlot = new Map();
        this._slotByOwner = new WeakMap();
        this._slotFrameId = [];
        this._ownerCount = 0;
        this._freeSlots = [];
        this._slotGeneration = [];
    }

    /** @internal */
    public get _numBuffers(): number {
        return this._buffers.length;
    }

    /** @internal */
    public get _indexBuffer(): number {
        return this._bufferIndex;
    }

    /** Gets or sets the name of this buffer */
    public get name(): string {
        return this._name;
    }

    public set name(value: string) {
        this._name = value;
    }

    /** Gets the current effect */
    public get currentEffect(): Nullable<Effect> {
        return this._currentEffect;
    }

    // Compares the packed 32-bit words, not their float values: integer uniforms share the float storage, and as floats
    // 0x80000000 (-0) equals 0 while words that are NaN (e.g. -1) never equal themselves.
    private _buffersEqual(buf1: Float32Array, buf2: Float32Array, cachedWords1?: Uint32Array, cachedWords2?: Uint32Array): boolean {
        const words1 =
            cachedWords1 && cachedWords1.buffer === buf1.buffer && cachedWords1.byteOffset === buf1.byteOffset && cachedWords1.length === buf1.length
                ? cachedWords1
                : UniformBuffer._GetWordView(buf1);
        const words2 =
            cachedWords2 && cachedWords2.buffer === buf2.buffer && cachedWords2.byteOffset === buf2.byteOffset && cachedWords2.length === buf2.length
                ? cachedWords2
                : UniformBuffer._GetWordView(buf2);
        const wordCount = words1.length;
        for (let i = 0; i < wordCount; ++i) {
            if (words1[i] !== words2[i]) {
                return false;
            }
        }
        return true;
    }

    private static _GetWordView(buf: Float32Array): Uint32Array {
        let words = UniformBuffer._WordViews.get(buf);
        if (!words) {
            words = new Uint32Array(buf.buffer, buf.byteOffset, buf.length);
            UniformBuffer._WordViews.set(buf, words);
        }
        return words;
    }

    // Same-type TypedArray.set copies the bytes, so a NaN word (an integer such as -1) and -0 reach the CPU copy bit for bit
    private _copyBuffer(src: Float32Array, dst: Float32Array): void {
        dst.set(src);
    }

    /**
     * Updates the WebGL Uniform Buffer on the GPU.
     * If the `dynamic` flag is set to true, no cache comparison is done.
     * Otherwise, the buffer will be updated only if the cache differs.
     */
    public update(): void {
        if (this._noUBO) {
            return;
        }

        // Frame rollover first, so a flush in a new frame never acts on the previous frame's buffer protection (no-op after setDataBuffer())
        this._checkNewFrame();

        if (this._createBufferOnWrite && this._needSync && !this._dynamic && this._buffer) {
            // Values still pending from an earlier frame, while a draw encoded again from its recorded commands references the current buffer:
            // flush them to another buffer, so the recorded draw keeps reading what it was recorded with. Not needed when the current buffer
            // already holds these values: the comparison below then skips the upload and the buffer stays bound
            const shadow = this._buffers.length > 1 ? this._buffers[this._bufferIndex][1] : undefined;
            if (!shadow || !this._buffersEqual(this._bufferData, shadow, this._bufferDataUInt32, this._bufferWordViews[this._bufferIndex])) {
                this._createNewBuffer();
            }
        }

        this.bindUniformBuffer();

        if (!this._buffer) {
            this.create();
            return;
        }

        if (!this._dynamic && (!this._needSync || (this._trackUBOsInFrame && this._slotGeneration[this._bufferIndex] === this._dataGeneration))) {
            this._needSync = false;
            this._createBufferOnWrite = this._trackUBOsInFrame;
            return;
        }

        // Keep the CPU copy of the current buffer in step with every upload, also while it is the only buffer (no comparison then):
        // once another buffer is added, the comparisons above and below rely on it
        const currentShadow = this._buffers && this._bufferIndex >= 0 ? this._buffers[this._bufferIndex]?.[1] : undefined;
        if (currentShadow) {
            if (this._buffers.length > 1 && this._buffersEqual(this._bufferData, currentShadow, this._bufferDataUInt32, this._bufferWordViews[this._bufferIndex])) {
                this._slotGeneration[this._bufferIndex] = this._dataGeneration;
                this._needSync = false;
                this._createBufferOnWrite = this._trackUBOsInFrame;
                return;
            }
            this._copyBuffer(this._bufferData, currentShadow);
        }

        this._bufferUpdatedLastFrame = true;

        this._engine.updateUniformBuffer(this._buffer, this._bufferData);

        if (this._trackUBOsInFrame) {
            this._slotGeneration[this._bufferIndex] = this._dataGeneration;
        }

        this._needSync = false;
        this._createBufferOnWrite = this._trackUBOsInFrame;
    }

    /**
     * Flushes the current uniform values into the GPU buffer owned by the draw context.
     * Invariant: `_buffers[i][1]` (the CPU shadow) always holds what the GPU buffer of slot i contains.
     * @param owner the draw context on behalf of which the update is done
     * @internal
     */
    public _updateOwnerKeyed(owner: WebGPUDrawContext): void {
        if (this._noUBO || !this._trackUBOsInFrame) {
            this.update();
            return;
        }
        if (!this._buffer) {
            this.create(); // _rebuild pushes slot 0, created from _bufferData, with a shadow copy of it
        }

        this._checkNewFrame();

        let idx = this._slotByOwner.get(owner);
        if (idx === undefined) {
            if (this._ownerCount === 0 && this._buffers.length === 1 && this._freeSlots.length === 0) {
                // the slot create() made and nobody has owned yet: hand it to the first owner instead of leaving it unused.
                // (Once an owner has released it, it is in _freeSlots and must be taken from there, or two owners could share it.)
                idx = 0;
            } else {
                idx = this._takeFreeSlot(true);
            }
            this._slotByOwner.set(owner, idx);
            this._ownerCount++;
            if (!owner._uniformBuffersWithOwnedSlot) {
                owner._uniformBuffersWithOwnedSlot = [];
            }
            owner._uniformBuffersWithOwnedSlot.push(this);
            this._ownerListsBySlot.set(idx, owner._uniformBuffersWithOwnedSlot);
        }

        if (this._slotGeneration[idx] === this._dataGeneration) {
            // The slot was last flushed with exactly the current data and nothing has been written since: nothing to
            // compare, nothing to upload, and no same-frame conflict is possible either (same bytes).
            this._bufferIndex = idx;
            this._buffer = this._buffers[idx][0];
            this.bindUniformBuffer();
            this._slotFrameId[idx] = this._currentFrameId;
            this._needSync = false;
            this._createBufferOnWrite = false;
            return;
        }

        const owned = this._buffers[idx][1];
        if (this._slotFrameId[idx] === this._currentFrameId && owned && !this._buffersEqual(this._bufferData, owned, this._bufferDataUInt32, this._bufferWordViews[idx])) {
            // The same context flushes a second time in the same frame with different values: the GPU has not consumed the
            // first values yet, so they must not be overwritten. Use a slot nobody owns for this flush.
            idx = this._takeFreeSlot(false);
        }

        this._bufferIndex = idx;
        this._buffer = this._buffers[idx][0];
        this.bindUniformBuffer();

        const shadow = this._buffers[idx][1];
        if (!shadow || !this._buffersEqual(this._bufferData, shadow, this._bufferDataUInt32, this._bufferWordViews[idx])) {
            if (shadow) {
                this._copyBuffer(this._bufferData, shadow);
            }
            this._bufferUpdatedLastFrame = true;
            this._engine.updateUniformBuffer(this._buffer, this._bufferData);
        }

        this._slotFrameId[idx] = this._currentFrameId;
        this._slotGeneration[idx] = this._dataGeneration;
        this._needSync = false;
        this._createBufferOnWrite = false; // slots are keyed on the owner, the updateXXX methods must never switch buffer
    }

    /**
     * Gets a slot that is not owned by any draw context and has not been flushed in the current frame, creating one if needed.
     * @param takeOwnership true to remove the slot from the free list (it is going to be owned by a context)
     * @returns the slot index
     */
    private _takeFreeSlot(takeOwnership: boolean): number {
        for (let i = 0; i < this._freeSlots.length; ++i) {
            const idx = this._freeSlots[i];
            if (this._slotFrameId[idx] !== this._currentFrameId) {
                if (takeOwnership) {
                    this._freeSlots[i] = this._freeSlots[this._freeSlots.length - 1];
                    this._freeSlots.pop();
                }
                return idx;
            }
        }

        this._rebuild();
        const idx = this._buffers.length - 1;
        if (!takeOwnership) {
            this._freeSlots.push(idx);
        }
        return idx;
    }

    /**
     * Releases the slot owned by a draw context (called when the context is disposed), so that another context can reuse it.
     * @param owner the draw context
     * @internal
     */
    public _releaseOwnerSlot(owner: WebGPUDrawContext): void {
        const idx = this._slotByOwner?.get(owner);
        if (idx === undefined) {
            return;
        }
        this._slotByOwner.delete(owner);
        const list = this._ownerListsBySlot.get(idx);
        if (list) {
            this._removeOwnerBacklink(list);
            this._ownerListsBySlot.delete(idx);
        }
        this._ownerCount--;
        // Keep _slotFrameId: a draw encoded earlier this frame may still need these bytes.
        this._freeSlots.push(idx);
    }

    /**
     * Whether the slots owned by two draw contexts hold the same bytes (see WebGPUEngine._hasSameDrawValues). Two slots flushed
     * with the same data generation do; otherwise their CPU copies are compared, and a slot found equal takes the generation of
     * the other one (the data generation changes on every change, also when the data comes back to what it was)
     * @param owner the draw context
     * @param reference the draw context it is compared to
     * @returns true if the slots hold the same bytes
     * @internal
     */
    public _isOwnerSlotEqual(owner: WebGPUDrawContext, reference: WebGPUDrawContext): boolean {
        const idx = this._slotByOwner?.get(owner);
        const referenceIdx = this._slotByOwner?.get(reference);
        if (idx === undefined || referenceIdx === undefined) {
            return false;
        }
        if (this._slotGeneration[idx] === this._slotGeneration[referenceIdx]) {
            return true;
        }
        const data = this._buffers[idx][1];
        const referenceData = this._buffers[referenceIdx][1];
        if (!data || !referenceData || !this._buffersEqual(data, referenceData, this._bufferWordViews[idx], this._bufferWordViews[referenceIdx])) {
            return false;
        }
        this._slotGeneration[idx] = this._slotGeneration[referenceIdx];
        return true;
    }

    /**
     * Marks the slot owned by a draw context as used in the current frame, as a flush does: a draw encoded again from its recorded
     * commands references it
     * @param owner the draw context
     * @internal
     */
    public _markOwnerSlotUsed(owner: WebGPUDrawContext): void {
        const idx = this._slotByOwner?.get(owner);
        if (idx !== undefined) {
            this._checkNewFrame();
            this._slotFrameId[idx] = this._currentFrameId;
        }
    }

    /**
     * Whether the last flush on behalf of a draw context used the slot it owns (and not a slot taken for a second flush in the frame)
     * @param owner the draw context
     * @returns true if the owned slot is bound
     * @internal
     */
    public _isOwnerSlotBound(owner: WebGPUDrawContext): boolean {
        return this._slotByOwner?.get(owner) === this._bufferIndex;
    }

    /**
     * Whether the buffer bound last is the first one of the frame: a draw recorded with a later one depends on the order of the
     * frame's writes
     * @returns true if it is the first buffer
     * @internal
     */
    public _isFirstBufferBound(): boolean {
        return this._noUBO || !this._trackUBOsInFrame || this._bufferIndex <= 0;
    }

    /**
     * Marks the buffer bound now as used in the current frame, as an update does: a draw encoded again from its recorded commands binds
     * it without updating it, and the first write of a frame would otherwise go to that buffer, under the draw, instead of a new one
     * @internal
     */
    public _markBufferUsed(): void {
        if (this._trackUBOsInFrame) {
            this._checkNewFrame();
            this._createBufferOnWrite = true;
        }
    }

    private _removeOwnerBacklink(list: UniformBuffer[]): void {
        const index = list.indexOf(this);
        if (index !== -1) {
            list[index] = list[list.length - 1];
            list.pop();
        }
    }

    private _createNewBuffer() {
        if (this._bufferIndex + 1 < this._buffers.length) {
            this._bufferIndex++;
            this._buffer = this._buffers[this._bufferIndex][0];
            this._createBufferOnWrite = false;
            this._needSync = true;
        } else {
            this._rebuild();
        }
    }

    private _checkNewFrame(): void {
        if (this._trackUBOsInFrame && this._currentFrameId !== this._engine.frameId) {
            this._currentFrameId = this._engine.frameId;
            this._createBufferOnWrite = false;
            if (this._buffers && this._buffers.length > 0) {
                // Values staged in an earlier frame and not flushed by update() yet are still pending: keep them marked for upload, or a later
                // write of equal values would find nothing changed and the GPU buffer would keep the older values
                const pendingSync = this._needSync;
                if (this._buffers.length === 1) {
                    this._needSync = pendingSync || !this._bufferUpdatedLastFrame;
                } else {
                    this._needSync = pendingSync || this._bufferIndex !== 0;
                }
                this._bufferIndex = 0;
                this._buffer = this._buffers[this._bufferIndex][0];
            } else {
                this._bufferIndex = -1;
            }
        }
    }

    /**
     * Updates the value of an uniform. The `update` method must be called afterwards to make it effective in the GPU.
     * @param uniformName Define the name of the uniform, as used in the uniform block in the shader.
     * @param data Define the flattened data
     * @param size Define the size of the data.
     */
    public updateUniform(uniformName: string, data: FloatArray, size: number) {
        this._checkNewFrame();

        let location = this._uniformLocations[uniformName];
        if (location === undefined) {
            if (this._buffer) {
                // Cannot add an uniform if the buffer is already created
                Logger.Error("Cannot add an uniform after UBO has been created. uniformName=" + uniformName);
                return;
            }
            this.addUniform(uniformName, size);
            location = this._uniformLocations[uniformName];
        }

        if (!this._buffer) {
            this.create();
        }

        // The int/uint setters (and the float ones) stage their values in _TempBuffer: compare and copy those as 32-bit words.
        // As floats, an integer can be -0 (0x80000000, equal to 0) or a NaN (never equal to itself, and a signaling NaN can be
        // rewritten as a quiet one when read as a number, e.g. -4194305 becomes -1).
        const words = data === UniformBuffer._TempBuffer ? UniformBuffer._TempBufferUInt32View : null;

        if (!this._dynamic) {
            // Cache for static uniform buffers
            let changed = false;

            if (words) {
                const dst = this._bufferDataUInt32;
                for (let i = 0; i < size; i++) {
                    if (dst[location + i] !== words[i]) {
                        if (!changed) {
                            changed = true;
                            if (this._createBufferOnWrite) {
                                this._createNewBuffer();
                            }
                        }
                        dst[location + i] = words[i];
                    }
                }
            } else if (size === 16 && !this._engine._features.uniformBufferHardCheckMatrix) {
                // We are checking the matrix cache before calling updateUniform so we do not need to check it here
                // Hence the test for size === 16 to simply commit the matrix values
                changed = true;
                if (this._createBufferOnWrite) {
                    this._createNewBuffer();
                }
                const dst = this._bufferData;
                for (let i = 0; i < 16; i++) {
                    dst[location + i] = data[i];
                }
            } else {
                const dst = this._bufferData;
                for (let i = 0; i < size; i++) {
                    if (dst[location + i] !== Math.fround(data[i])) {
                        if (!changed) {
                            changed = true;
                            if (this._createBufferOnWrite) {
                                this._createNewBuffer();
                            }
                        }
                        dst[location + i] = data[i];
                    }
                }
            }

            this._needSync = this._needSync || changed;
            if (changed) {
                this._dataGeneration++;
            }
        } else if (words) {
            // No cache for dynamic
            const dst = this._bufferDataUInt32;
            for (let i = 0; i < size; i++) {
                dst[location + i] = words[i];
            }
            this._dataGeneration++;
        } else {
            // No cache for dynamic
            const dst = this._bufferData;
            for (let i = 0; i < size; i++) {
                dst[location + i] = data[i];
            }
            this._dataGeneration++;
        }
    }

    /**
     * Updates the value of an uniform. The `update` method must be called afterwards to make it effective in the GPU.
     * @param uniformName Define the name of the uniform, as used in the uniform block in the shader.
     * @param data Define the flattened data
     * @param size Define the size of the data.
     */
    public updateUniformArray(uniformName: string, data: FloatArray, size: number) {
        this._checkNewFrame();

        const location = this._uniformLocations[uniformName];
        if (location === undefined) {
            Logger.Error("Cannot add an uniform Array dynamically. Please, add it using addUniform and make sure that uniform buffers are supported by the current engine.");
            return;
        }

        if (!this._buffer) {
            this.create();
        }

        const arraySizes = this._uniformArraySizes[uniformName];
        // Integer arrays are staged in _TempBuffer: compare and copy them as words (see updateUniform)
        const words = data === UniformBuffer._TempBuffer ? UniformBuffer._TempBufferUInt32View : null;

        if (!this._dynamic) {
            // Cache for static uniform buffers
            let changed = false;
            let countToFour = 0;
            let baseStride = 0;
            for (let i = 0; i < size; i++) {
                const index = location + baseStride * 4 + countToFour;
                if (words ? this._bufferDataUInt32[index] !== words[i] : this._bufferData[index] !== Tools.FloatRound(data[i])) {
                    changed = true;
                    if (this._createBufferOnWrite) {
                        this._createNewBuffer();
                    }
                    if (words) {
                        this._bufferDataUInt32[index] = words[i];
                    } else {
                        this._bufferData[index] = data[i];
                    }
                }
                countToFour++;
                if (countToFour === arraySizes.strideSize) {
                    for (; countToFour < 4; countToFour++) {
                        this._bufferData[location + baseStride * 4 + countToFour] = 0;
                    }
                    countToFour = 0;
                    baseStride++;
                }
            }

            this._needSync = this._needSync || changed;
            if (changed) {
                this._dataGeneration++;
            }
        } else if (words && arraySizes && size <= arraySizes.arraySize * arraySizes.strideSize) {
            // No cache for dynamic. Packed input for a registered array: same layout as the static path, each element padded to a vec4.
            // Flat uniforms and input that is already padded are copied word for word below
            let countToFour = 0;
            let baseStride = 0;
            for (let i = 0; i < size; i++) {
                this._bufferDataUInt32[location + baseStride * 4 + countToFour] = words[i];
                countToFour++;
                if (countToFour === arraySizes.strideSize) {
                    for (; countToFour < 4; countToFour++) {
                        this._bufferDataUInt32[location + baseStride * 4 + countToFour] = 0;
                    }
                    countToFour = 0;
                    baseStride++;
                }
            }
            this._dataGeneration++;
        } else if (words) {
            // No cache for dynamic
            for (let i = 0; i < size; i++) {
                this._bufferDataUInt32[location + i] = words[i];
            }
            this._dataGeneration++;
        } else {
            // No cache for dynamic
            for (let i = 0; i < size; i++) {
                this._bufferData[location + i] = data[i];
            }
            this._dataGeneration++;
        }
    }

    // Matrix cache
    private _valueCache: { [key: string]: number } = {};
    private _cacheMatrix(name: string, matrix: IMatrixLike): boolean {
        this._checkNewFrame();

        const cache = this._valueCache[name];
        const flag = matrix.updateFlag;
        if (cache !== undefined && cache === flag) {
            return false;
        }

        this._valueCache[name] = flag;
        return true;
    }

    // Update methods

    private _updateMatrix3x3ForUniform(name: string, matrix: Float32Array): void {
        // To match std140, matrix must be realigned
        for (let i = 0; i < 3; i++) {
            UniformBuffer._TempBuffer[i * 4] = matrix[i * 3];
            UniformBuffer._TempBuffer[i * 4 + 1] = matrix[i * 3 + 1];
            UniformBuffer._TempBuffer[i * 4 + 2] = matrix[i * 3 + 2];
            UniformBuffer._TempBuffer[i * 4 + 3] = 0.0;
        }

        this.updateUniform(name, UniformBuffer._TempBuffer, 12);
    }

    private _updateMatrix3x3ForEffect(name: string, matrix: Float32Array): void {
        this._currentEffect.setMatrix3x3(name, matrix);
    }

    private _updateMatrix2x2ForEffect(name: string, matrix: Float32Array): void {
        this._currentEffect.setMatrix2x2(name, matrix);
    }

    private _updateMatrix2x2ForUniform(name: string, matrix: Float32Array): void {
        // To match std140, matrix must be realigned
        for (let i = 0; i < 2; i++) {
            UniformBuffer._TempBuffer[i * 4] = matrix[i * 2];
            UniformBuffer._TempBuffer[i * 4 + 1] = matrix[i * 2 + 1];
            UniformBuffer._TempBuffer[i * 4 + 2] = 0.0;
            UniformBuffer._TempBuffer[i * 4 + 3] = 0.0;
        }

        this.updateUniform(name, UniformBuffer._TempBuffer, 8);
    }

    private _updateFloatForEffect(name: string, x: number, suffix = "") {
        this._currentEffect.setFloat(name + suffix, x);
    }

    private _updateFloatForUniform(name: string, x: number) {
        UniformBuffer._TempBuffer[0] = x;
        this.updateUniform(name, UniformBuffer._TempBuffer, 1);
    }

    private _updateFloat2ForEffect(name: string, x: number, y: number, suffix = "") {
        this._currentEffect.setFloat2(name + suffix, x, y);
    }

    private _updateFloat2ForUniform(name: string, x: number, y: number) {
        UniformBuffer._TempBuffer[0] = x;
        UniformBuffer._TempBuffer[1] = y;
        this.updateUniform(name, UniformBuffer._TempBuffer, 2);
    }

    private _updateFloat3ForEffect(name: string, x: number, y: number, z: number, suffix = "") {
        this._currentEffect.setFloat3(name + suffix, x, y, z);
    }

    private _updateFloat3ForUniform(name: string, x: number, y: number, z: number) {
        UniformBuffer._TempBuffer[0] = x;
        UniformBuffer._TempBuffer[1] = y;
        UniformBuffer._TempBuffer[2] = z;
        this.updateUniform(name, UniformBuffer._TempBuffer, 3);
    }

    private _updateFloat4ForEffect(name: string, x: number, y: number, z: number, w: number, suffix = "") {
        this._currentEffect.setFloat4(name + suffix, x, y, z, w);
    }

    private _updateFloat4ForUniform(name: string, x: number, y: number, z: number, w: number) {
        UniformBuffer._TempBuffer[0] = x;
        UniformBuffer._TempBuffer[1] = y;
        UniformBuffer._TempBuffer[2] = z;
        UniformBuffer._TempBuffer[3] = w;
        this.updateUniform(name, UniformBuffer._TempBuffer, 4);
    }

    private _updateFloatArrayForEffect(name: string, array: Float32Array, suffix = "") {
        switch (this._uniformArraySizes[name]?.strideSize) {
            case 2:
                this._currentEffect.setFloatArray2(name + suffix, array);
                break;
            case 3:
                this._currentEffect.setFloatArray3(name + suffix, array);
                break;
            case 4:
                this._currentEffect.setFloatArray4(name + suffix, array);
                break;
            default:
                this._currentEffect.setFloatArray(name + suffix, array);
                break;
        }
    }

    private _updateFloatArrayForUniform(name: string, array: Float32Array) {
        this.updateUniformArray(name, array, array.length);
    }

    private _updateArrayForEffect(name: string, array: number[]) {
        this._currentEffect.setArray(name, array);
    }

    private _updateArrayForUniform(name: string, array: number[]) {
        this.updateUniformArray(name, array, array.length);
    }

    private _updateIntArrayForEffect(name: string, array: Int32Array) {
        this._currentEffect.setIntArray(name, array);
    }

    private _updateIntArrayForUniform(name: string, array: Int32Array) {
        UniformBuffer._TempBufferInt32View.set(array);
        this.updateUniformArray(name, UniformBuffer._TempBuffer, array.length);
    }

    private _updateUIntArrayForEffect(name: string, array: Uint32Array) {
        this._currentEffect.setUIntArray(name, array);
    }

    private _updateUIntArrayForUniform(name: string, array: Uint32Array) {
        UniformBuffer._TempBufferUInt32View.set(array);
        this.updateUniformArray(name, UniformBuffer._TempBuffer, array.length);
    }

    private _updateMatrixForEffect(name: string, mat: IMatrixLike) {
        this._currentEffect.setMatrix(name, mat);
    }

    private _updateMatrixForUniform(name: string, mat: IMatrixLike) {
        if (this._cacheMatrix(name, mat)) {
            this.updateUniform(name, <any>mat.asArray(), 16);
        }
    }

    private _updateMatricesForEffect(name: string, mat: Float32Array) {
        this._currentEffect.setMatrices(name, mat);
    }

    private _updateMatricesForUniform(name: string, mat: Float32Array) {
        this.updateUniform(name, mat, mat.length);
    }

    private _updateVector3ForEffect(name: string, vector: IVector3Like) {
        this._currentEffect.setVector3(name, vector);
    }

    private _updateVector3ForUniform(name: string, vector: IVector3Like) {
        UniformBuffer._TempBuffer[0] = vector.x;
        UniformBuffer._TempBuffer[1] = vector.y;
        UniformBuffer._TempBuffer[2] = vector.z;
        this.updateUniform(name, UniformBuffer._TempBuffer, 3);
    }

    private _updateVector4ForEffect(name: string, vector: IVector4Like) {
        this._currentEffect.setVector4(name, vector);
    }

    private _updateVector4ForUniform(name: string, vector: IVector4Like) {
        UniformBuffer._TempBuffer[0] = vector.x;
        UniformBuffer._TempBuffer[1] = vector.y;
        UniformBuffer._TempBuffer[2] = vector.z;
        UniformBuffer._TempBuffer[3] = vector.w;
        this.updateUniform(name, UniformBuffer._TempBuffer, 4);
    }

    private _updateColor3ForEffect(name: string, color: IColor3Like, suffix = "") {
        this._currentEffect.setColor3(name + suffix, color);
    }

    private _updateColor3ForUniform(name: string, color: IColor3Like) {
        UniformBuffer._TempBuffer[0] = color.r;
        UniformBuffer._TempBuffer[1] = color.g;
        UniformBuffer._TempBuffer[2] = color.b;
        this.updateUniform(name, UniformBuffer._TempBuffer, 3);
    }

    private _updateColor4ForEffect(name: string, color: IColor3Like, alpha: number, suffix = "") {
        this._currentEffect.setColor4(name + suffix, color, alpha);
    }

    private _updateDirectColor4ForEffect(name: string, color: IColor4Like, suffix = "") {
        this._currentEffect.setDirectColor4(name + suffix, color);
    }

    private _updateColor4ForUniform(name: string, color: IColor3Like, alpha: number) {
        UniformBuffer._TempBuffer[0] = color.r;
        UniformBuffer._TempBuffer[1] = color.g;
        UniformBuffer._TempBuffer[2] = color.b;
        UniformBuffer._TempBuffer[3] = alpha;
        this.updateUniform(name, UniformBuffer._TempBuffer, 4);
    }

    private _updateDirectColor4ForUniform(name: string, color: IColor4Like) {
        UniformBuffer._TempBuffer[0] = color.r;
        UniformBuffer._TempBuffer[1] = color.g;
        UniformBuffer._TempBuffer[2] = color.b;
        UniformBuffer._TempBuffer[3] = color.a;
        this.updateUniform(name, UniformBuffer._TempBuffer, 4);
    }

    private _updateIntForEffect(name: string, x: number, suffix = "") {
        this._currentEffect.setInt(name + suffix, x);
    }

    private _updateIntForUniform(name: string, x: number) {
        UniformBuffer._TempBufferInt32View[0] = x;
        this.updateUniform(name, UniformBuffer._TempBuffer, 1);
    }

    private _updateInt2ForEffect(name: string, x: number, y: number, suffix = "") {
        this._currentEffect.setInt2(name + suffix, x, y);
    }

    private _updateInt2ForUniform(name: string, x: number, y: number) {
        UniformBuffer._TempBufferInt32View[0] = x;
        UniformBuffer._TempBufferInt32View[1] = y;
        this.updateUniform(name, UniformBuffer._TempBuffer, 2);
    }

    private _updateInt3ForEffect(name: string, x: number, y: number, z: number, suffix = "") {
        this._currentEffect.setInt3(name + suffix, x, y, z);
    }

    private _updateInt3ForUniform(name: string, x: number, y: number, z: number) {
        UniformBuffer._TempBufferInt32View[0] = x;
        UniformBuffer._TempBufferInt32View[1] = y;
        UniformBuffer._TempBufferInt32View[2] = z;
        this.updateUniform(name, UniformBuffer._TempBuffer, 3);
    }

    private _updateInt4ForEffect(name: string, x: number, y: number, z: number, w: number, suffix = "") {
        this._currentEffect.setInt4(name + suffix, x, y, z, w);
    }

    private _updateInt4ForUniform(name: string, x: number, y: number, z: number, w: number) {
        UniformBuffer._TempBufferInt32View[0] = x;
        UniformBuffer._TempBufferInt32View[1] = y;
        UniformBuffer._TempBufferInt32View[2] = z;
        UniformBuffer._TempBufferInt32View[3] = w;
        this.updateUniform(name, UniformBuffer._TempBuffer, 4);
    }

    private _updateUIntForEffect(name: string, x: number, suffix = "") {
        this._currentEffect.setUInt(name + suffix, x);
    }

    private _updateUIntForUniform(name: string, x: number) {
        UniformBuffer._TempBufferUInt32View[0] = x;
        this.updateUniform(name, UniformBuffer._TempBuffer, 1);
    }

    private _updateUInt2ForEffect(name: string, x: number, y: number, suffix = "") {
        this._currentEffect.setUInt2(name + suffix, x, y);
    }

    private _updateUInt2ForUniform(name: string, x: number, y: number) {
        UniformBuffer._TempBufferUInt32View[0] = x;
        UniformBuffer._TempBufferUInt32View[1] = y;
        this.updateUniform(name, UniformBuffer._TempBuffer, 2);
    }

    private _updateUInt3ForEffect(name: string, x: number, y: number, z: number, suffix = "") {
        this._currentEffect.setUInt3(name + suffix, x, y, z);
    }

    private _updateUInt3ForUniform(name: string, x: number, y: number, z: number) {
        UniformBuffer._TempBufferUInt32View[0] = x;
        UniformBuffer._TempBufferUInt32View[1] = y;
        UniformBuffer._TempBufferUInt32View[2] = z;
        this.updateUniform(name, UniformBuffer._TempBuffer, 3);
    }

    private _updateUInt4ForEffect(name: string, x: number, y: number, z: number, w: number, suffix = "") {
        this._currentEffect.setUInt4(name + suffix, x, y, z, w);
    }

    private _updateUInt4ForUniform(name: string, x: number, y: number, z: number, w: number) {
        UniformBuffer._TempBufferUInt32View[0] = x;
        UniformBuffer._TempBufferUInt32View[1] = y;
        UniformBuffer._TempBufferUInt32View[2] = z;
        UniformBuffer._TempBufferUInt32View[3] = w;
        this.updateUniform(name, UniformBuffer._TempBuffer, 4);
    }

    /**
     * Sets a sampler uniform on the effect.
     * @param name Define the name of the sampler.
     * @param texture Define the texture to set in the sampler
     */
    public setTexture(name: string, texture: Nullable<ThinTexture>) {
        this._currentEffect.setTexture(name, texture);
    }

    /**
     * Sets an array of sampler uniforms on the effect.
     * @param name Define the name of uniform.
     * @param textures Define the textures to set in the array of samplers
     */
    public setTextureArray(name: string, textures: ThinTexture[]) {
        this._currentEffect.setTextureArray(name, textures);
    }
    /**
     * Sets a sampler uniform on the effect.
     * @param name Define the name of the sampler.
     * @param texture Define the (internal) texture to set in the sampler
     */
    public bindTexture(name: string, texture: Nullable<InternalTexture>) {
        this._currentEffect._bindTexture(name, texture);
    }

    /**
     * Directly updates the value of the uniform in the cache AND on the GPU.
     * @param uniformName Define the name of the uniform, as used in the uniform block in the shader.
     * @param data Define the flattened data
     */
    public updateUniformDirectly(uniformName: string, data: FloatArray) {
        this.updateUniform(uniformName, data, data.length);

        this.update();
    }

    /**
     * Associates an effect to this uniform buffer
     * @param effect Define the effect to associate the buffer to
     * @param name Name of the uniform block in the shader.
     */
    public bindToEffect(effect: Effect, name: string): void {
        this._currentEffect = effect;
        this._currentEffectName = name;
    }

    /**
     * Binds the current (GPU) buffer to the effect
     */
    public bindUniformBuffer(): void {
        if (!this._noUBO && this._buffer && this._currentEffect) {
            this._currentEffect.bindUniformBuffer(this._buffer, this._currentEffectName);
        }
    }

    /**
     * Dissociates the current effect from this uniform buffer
     */
    public unbindEffect(): void {
        this._currentEffect = undefined as any;
        this._currentEffectName = undefined as any;
    }

    /**
     * Sets the current state of the class (_bufferIndex, _buffer) to point to the data buffer passed in parameter if this buffer is one of the buffers handled by the class (meaning if it can be found in the _buffers array)
     * This method is meant to be able to update a buffer at any time: just call setDataBuffer to set the class in the right state, call some updateXXX methods and then call udpate() => that will update the GPU buffer on the graphic card
     * @param dataBuffer buffer to look for
     * @returns true if the buffer has been found and the class internal state points to it, else false
     */
    public setDataBuffer(dataBuffer: DataBuffer): boolean {
        if (!this._buffers) {
            return this._buffer === dataBuffer;
        }

        for (let b = 0; b < this._buffers.length; ++b) {
            const buffer = this._buffers[b];
            if (buffer[0] === dataBuffer) {
                this._bufferIndex = b;
                this._buffer = dataBuffer;
                this._createBufferOnWrite = false;
                this._currentEffect = undefined as any;
                // Note that if _buffers.length == 1, _bufferData already contains the right data (it was last flushed to this only buffer)
                if (this._buffers.length > 1 && this._buffers[b][1]) {
                    this._bufferData.set(this._buffers[b][1]!);
                    this._dataGeneration++;
                }
                this._valueCache = {};
                // The following line prevents the current buffer (_buffer / _bufferIndex) from being updated during subsequent calls to updateXXX() due to a call to _checkNewFrame()
                // If we called setDataBuffer, it means that we want to update the buffer we just defined and not another one (_checkNewFrame() can modify the current buffer).
                this._currentFrameId = this._engine.frameId;
                return true;
            }
        }

        return false;
    }

    /**
     * Checks if the uniform buffer has a uniform with the given name.
     * @param name Name of the uniform to check
     * @returns True if the uniform exists, false otherwise.
     */
    public has(name: string): boolean {
        return this._uniformLocations[name] !== undefined;
    }

    /**
     * Disposes the uniform buffer.
     */
    public dispose(): void {
        if (this._noUBO) {
            return;
        }

        const uniformBuffers = this._engine._uniformBuffers;
        const index = uniformBuffers.indexOf(this);

        if (index !== -1) {
            uniformBuffers[index] = uniformBuffers[uniformBuffers.length - 1];
            uniformBuffers.pop();
        }

        if (this._trackUBOsInFrame && this._buffers) {
            this._resetOwnerSlots();
            for (let i = 0; i < this._buffers.length; ++i) {
                const buffer = this._buffers[i][0];
                this._engine._releaseBuffer(buffer);
            }
            this._buffers = [];
            this._bufferWordViews = [];
            this._buffer = null;
            this._bufferIndex = -1;
        } else if (this._buffer && this._engine._releaseBuffer(this._buffer)) {
            this._buffer = null;
        }
    }
}
