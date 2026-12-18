import { type DataBuffer } from "core/Buffers/dataBuffer";
import { type StorageBuffer } from "../../Buffers/storageBuffer";
import { type IComputeContext } from "../../Compute/IComputeContext";
import { type BaseTexture } from "../../Materials/Textures/baseTexture";
import { type TextureSampler } from "../../Materials/Textures/textureSampler";
import { type UniformBuffer } from "../../Materials/uniformBuffer";
import { Logger } from "../../Misc/logger";
import { type ComputeBindingList, type ComputeBindingMapping, ComputeBindingType } from "../Extensions/engine.computeShader.pure";
import { type WebGPUCacheSampler } from "./webgpuCacheSampler";
import * as WebGPUConstants from "./webgpuConstants";
import { type WebGPUHardwareTexture } from "./webgpuHardwareTexture";
import { type ExternalTexture } from "core/Materials/Textures/externalTexture";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";

interface ICachedComputeGroup {
    group: GPUBindGroup;
    resources: GPUBindingResource[];
}

// Bind group descriptors contain both opaque GPU objects and mutable buffer ranges.
class ComputeBufferBinding implements GPUBufferBinding {
    public readonly offset = 0;
    constructor(
        public buffer: GPUBuffer,
        public size: number
    ) {}
}

/** @internal */
export class WebGPUComputeContext implements IComputeContext {
    private static _Counter = 0;

    public readonly uniqueId: number;

    private _device: GPUDevice;
    private _cacheSampler: WebGPUCacheSampler;
    private _bindGroups: GPUBindGroup[] = [];
    private _bindGroupsValid = false;
    private _bindGroupsExposed = false;
    private _bindGroupEntries: GPUBindGroupEntry[][];
    // Groups with an external texture, marked while their entries are refreshed. The imported handle expires, so their bind groups are never retained.
    private _volatileGroups: boolean[] = [];
    private _pipeline?: GPUComputePipeline;
    private _recentGroups?: ICachedComputeGroup[][];

    public getBindGroups(bindings: ComputeBindingList, computePipeline: GPUComputePipeline, bindingsMapping?: ComputeBindingMapping): GPUBindGroup[] {
        this._prepareBindGroups(bindings, computePipeline, bindingsMapping);
        this._bindGroupsExposed = true;
        return this._bindGroups;
    }

    public bindGroupsToPass(pass: GPUComputePassEncoder, bindings: ComputeBindingList, computePipeline: GPUComputePipeline, bindingsMapping?: ComputeBindingMapping): void {
        this._prepareBindGroups(bindings, computePipeline, bindingsMapping);
        for (let i = 0; i < this._bindGroups.length; ++i) {
            const group = this._bindGroups[i];
            if (group) {
                pass.setBindGroup(i, group);
            }
        }
    }

    private _prepareBindGroups(bindings: ComputeBindingList, computePipeline: GPUComputePipeline, bindingsMapping?: ComputeBindingMapping): void {
        if (!bindingsMapping) {
            throw new Error("WebGPUComputeContext.getBindGroups: bindingsMapping is required until browsers support reflection for wgsl shaders!");
        }
        if (this._pipeline !== computePipeline) {
            this.clear();
            this._pipeline = computePipeline;
        }
        if (!this._bindGroupsValid) {
            const bindGroupEntriesExist = this._bindGroupEntries.length > 0;
            for (const key in bindings) {
                const binding = bindings[key],
                    location = bindingsMapping[key],
                    group = location.group,
                    index = location.binding,
                    type = binding.type,
                    object = binding.object;
                let indexInGroupEntries = binding.indexInGroupEntries;

                let entries = this._bindGroupEntries[group];
                if (!entries) {
                    entries = this._bindGroupEntries[group] = [];
                }

                switch (type) {
                    case ComputeBindingType.Sampler: {
                        const sampler = object as TextureSampler;
                        if (indexInGroupEntries !== undefined && bindGroupEntriesExist) {
                            entries[indexInGroupEntries].resource = this._cacheSampler.getSampler(sampler);
                        } else {
                            binding.indexInGroupEntries = entries.length;
                            entries.push({
                                binding: index,
                                resource: this._cacheSampler.getSampler(sampler),
                            });
                        }
                        break;
                    }

                    case ComputeBindingType.Texture:
                    case ComputeBindingType.TextureWithoutSampler: {
                        const texture = object as BaseTexture;
                        const hardwareTexture = texture._texture!._hardwareTexture as WebGPUHardwareTexture;
                        if (indexInGroupEntries !== undefined && bindGroupEntriesExist) {
                            if (type === ComputeBindingType.Texture) {
                                entries[indexInGroupEntries++].resource = this._cacheSampler.getSampler(texture._texture!);
                            }
                            entries[indexInGroupEntries].resource = hardwareTexture.view!;
                        } else {
                            binding.indexInGroupEntries = entries.length;
                            if (type === ComputeBindingType.Texture) {
                                entries.push({
                                    binding: index - 1,
                                    resource: this._cacheSampler.getSampler(texture._texture!),
                                });
                            }
                            entries.push({
                                binding: index,
                                resource: hardwareTexture.view!,
                            });
                        }
                        break;
                    }

                    case ComputeBindingType.InternalTexture: {
                        const texture = object as InternalTexture;
                        const hardwareTexture = texture._hardwareTexture as WebGPUHardwareTexture;
                        if (indexInGroupEntries !== undefined && bindGroupEntriesExist) {
                            entries[indexInGroupEntries].resource = hardwareTexture.view!;
                        } else {
                            binding.indexInGroupEntries = entries.length;
                            entries.push({
                                binding: index,
                                resource: hardwareTexture.view!,
                            });
                        }
                        break;
                    }

                    case ComputeBindingType.StorageTexture: {
                        const texture = object as BaseTexture;
                        const hardwareTexture = texture._texture!._hardwareTexture as WebGPUHardwareTexture;
                        if ((hardwareTexture.textureAdditionalUsages & WebGPUConstants.TextureUsage.StorageBinding) === 0) {
                            Logger.Error(`computeDispatch: The texture (name=${texture.name}, uniqueId=${texture.uniqueId}) is not a storage texture!`, 50);
                        }
                        if (indexInGroupEntries !== undefined && bindGroupEntriesExist) {
                            entries[indexInGroupEntries].resource = hardwareTexture.viewForWriting!;
                        } else {
                            binding.indexInGroupEntries = entries.length;
                            entries.push({
                                binding: index,
                                resource: hardwareTexture.viewForWriting!,
                            });
                        }
                        break;
                    }

                    case ComputeBindingType.ExternalTexture: {
                        this._volatileGroups[group] = true;
                        const texture = object as ExternalTexture;
                        const externalTexture = texture.underlyingResource;
                        if (indexInGroupEntries !== undefined && bindGroupEntriesExist) {
                            entries[indexInGroupEntries].resource = this._device.importExternalTexture({ source: externalTexture });
                        } else {
                            binding.indexInGroupEntries = entries.length;
                            entries.push({
                                binding: index,
                                resource: this._device.importExternalTexture({ source: externalTexture }),
                            });
                        }
                        break;
                    }

                    case ComputeBindingType.UniformBuffer:
                    case ComputeBindingType.StorageBuffer:
                    case ComputeBindingType.DataBuffer: {
                        const dataBuffer =
                            type === ComputeBindingType.DataBuffer
                                ? (object as DataBuffer)
                                : type === ComputeBindingType.UniformBuffer
                                  ? (object as UniformBuffer).getBuffer()!
                                  : (object as StorageBuffer).getBuffer();
                        const webgpuBuffer = dataBuffer.underlyingResource as GPUBuffer;
                        if (indexInGroupEntries !== undefined && bindGroupEntriesExist) {
                            (entries[indexInGroupEntries].resource as GPUBufferBinding).buffer = webgpuBuffer;
                            (entries[indexInGroupEntries].resource as GPUBufferBinding).size = dataBuffer.capacity;
                        } else {
                            binding.indexInGroupEntries = entries.length;
                            entries.push({
                                binding: index,
                                resource: new ComputeBufferBinding(webgpuBuffer, dataBuffer.capacity),
                            });
                        }
                        break;
                    }
                }
            }

            for (let i = 0; i < this._bindGroupEntries.length; ++i) {
                const entries = this._bindGroupEntries[i];
                if (!entries) {
                    this._bindGroups[i] = undefined as any;
                    continue;
                }
                this._bindGroups[i] = this._getBindGroup(computePipeline, i, entries, this._volatileGroups[i] === true);
                this._volatileGroups[i] = false;
            }

            this._bindGroups.length = this._bindGroupEntries.length;
            this._bindGroupsValid = true;
        }
    }

    constructor(device: GPUDevice, cacheSampler: WebGPUCacheSampler) {
        this._device = device;
        this._cacheSampler = cacheSampler;
        this.uniqueId = WebGPUComputeContext._Counter++;
        this._bindGroupEntries = [];
        this.clear();
    }

    private _getBindGroup(pipeline: GPUComputePipeline, index: number, entries: GPUBindGroupEntry[], isVolatile: boolean): GPUBindGroup {
        if (!this._recentGroups || isVolatile) {
            if (this._recentGroups?.[index]) {
                this._recentGroups[index].length = 0;
            }
            return this._device.createBindGroup({ layout: pipeline.getBindGroupLayout(index), entries });
        }
        // Two signatures cover alternating storage buffers. Keep them on the dispatch context,
        // not on the pipeline: unrelated systems can share a compiled effect.
        // The last slot holds the most recently used signature, so a third signature replaces the least recently used one.
        const recent = (this._recentGroups[index] ??= []);
        for (let slot = 0; slot < recent.length; ++slot) {
            const cached = recent[slot];
            if (cached.resources.length !== entries.length) {
                continue;
            }
            let i = 0;
            for (; i < entries.length; ++i) {
                // Binding numbers are fixed when the context appends an entry.
                const a = entries[i].resource;
                const b = cached.resources[i];
                if (a === b) {
                    continue;
                }
                if (!(a instanceof ComputeBufferBinding && b instanceof ComputeBufferBinding && a.buffer === b.buffer && a.size === b.size)) {
                    break;
                }
            }
            if (i === entries.length) {
                if (slot === 0 && recent.length === 2) {
                    recent[0] = recent[1];
                    recent[1] = cached;
                }
                return cached.group;
            }
        }
        const group = this._device.createBindGroup({ layout: pipeline.getBindGroupLayout(index), entries });
        let record: ICachedComputeGroup;
        if (recent.length === 2) {
            record = recent[0];
            recent[0] = recent[1];
            recent[1] = record;
            record.group = group;
        } else {
            record = { group, resources: [] };
            recent.push(record);
        }
        for (let i = 0; i < entries.length; ++i) {
            const r = entries[i].resource;
            const old = record.resources[i];
            if (r instanceof ComputeBufferBinding && old instanceof ComputeBufferBinding) {
                old.buffer = r.buffer;
                old.size = r.size;
            } else {
                record.resources[i] = r instanceof ComputeBufferBinding ? new ComputeBufferBinding(r.buffer, r.size) : r;
            }
        }
        record.resources.length = entries.length;
        return group;
    }

    public clear(reuseMatchingGroups = false): void {
        this._recentGroups = reuseMatchingGroups ? (this._recentGroups ?? []) : undefined;
        this._bindGroupsValid = false;
        // Dispatch consumes the list immediately. Only detach storage returned to a caller.
        if (this._bindGroupsExposed) {
            this._bindGroups = [];
            this._bindGroupsExposed = false;
        } else if (!reuseMatchingGroups) {
            this._bindGroups.length = 0;
        }
        // A retaining clear keeps the list as is: the next dispatch overwrites every slot, and truncating the list would only make it allocate its storage again.
        // Don't reset _bindGroupEntries if they have already been created, they are still ok even if we have to clear _bindGroups (the layout of the compute shader can't change once created)
    }
}
