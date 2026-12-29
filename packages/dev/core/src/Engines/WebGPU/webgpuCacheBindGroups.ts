/* eslint-disable babylonjs/available */
/* eslint-disable jsdoc/require-jsdoc */
import { Logger } from "../../Misc/logger";
import { type WebGPUCacheSampler } from "./webgpuCacheSampler";
import { type WebGPUMaterialContext } from "./webgpuMaterialContext";
import { type WebGPUPipelineContext } from "./webgpuPipelineContext";
import { type WebGPUEngine } from "../webgpuEngine";
import { type WebGPUHardwareTexture } from "./webgpuHardwareTexture";
import { type InternalTexture } from "../../Materials/Textures/internalTexture";
import { type ExternalTexture } from "../../Materials/Textures/externalTexture";
import { type WebGPUDrawContext } from "./webgpuDrawContext";
import { type DataBuffer } from "../../Buffers/dataBuffer";
import { type Nullable } from "../../types";

/**
 * Sampler hash codes are 19 bits long, so using a start value of 2^20 for buffer ids will ensure we can't have any collision with the sampler hash codes
 */
const BufferIdStart = 1 << 20;

/**
 * textureIdStart is added to texture ids to ensure we can't have any collision with the buffer ids / sampler hash codes.
 * 2^35 for textureIdStart means we can have:
 * - 2^(35-20) = 2^15 = 32768 possible buffer ids
 * - 2^(53-35) = 2^18 = 524288 possible texture ids
 */
const TextureIdStart = 2 ** 35;

class WebGPUBindGroupCacheNode {
    public values: { [id: number]: WebGPUBindGroupCacheNode };
    public bindGroups: GPUBindGroup[];

    constructor() {
        this.values = {};
    }
}

/** @internal */
export class WebGPUCacheBindGroups {
    public static NumBindGroupsCreatedTotal = 0;
    public static NumBindGroupsCreatedLastFrame = 0;
    public static NumBindGroupsLookupLastFrame = 0;
    public static NumBindGroupsNoLookupLastFrame = 0;

    private static _Cache: WebGPUBindGroupCacheNode = new WebGPUBindGroupCacheNode();
    // A whole-set miss often changes a mesh group but leaves the view group untouched. Two eye passes without
    // multiview alternate the view buffer, so each layout keeps its two most recently used one-buffer groups.
    private static _RecentBufferGroups = new WeakMap<GPUBindGroupLayout, (GPUBufferBinding & { group: GPUBindGroup })[]>();

    // Cache keys of the buffers and textures released since the last purge of the cache
    private static _ReleasedIds = new Set<number>();
    // Number of bind group sets in the cache, and that number right after the last purge
    private static _NumCachedSets = 0;
    private static _NumCachedSetsAfterPurge = 0;

    private static _NumBindGroupsCreatedCurrentFrame = 0;
    private static _NumBindGroupsLookupCurrentFrame = 0;
    private static _NumBindGroupsNoLookupCurrentFrame = 0;

    private _device: GPUDevice;
    private _cacheSampler: WebGPUCacheSampler;
    private _engine: WebGPUEngine;

    public disabled = false;

    public static get Statistics() {
        return {
            totalCreated: WebGPUCacheBindGroups.NumBindGroupsCreatedTotal,
            lastFrameCreated: WebGPUCacheBindGroups.NumBindGroupsCreatedLastFrame,
            lookupLastFrame: WebGPUCacheBindGroups.NumBindGroupsLookupLastFrame,
            noLookupLastFrame: WebGPUCacheBindGroups.NumBindGroupsNoLookupLastFrame,
        };
    }

    public static ResetCache() {
        WebGPUCacheBindGroups._Cache = new WebGPUBindGroupCacheNode();
        WebGPUCacheBindGroups._RecentBufferGroups = new WeakMap();
        WebGPUCacheBindGroups._ReleasedIds.clear();
        WebGPUCacheBindGroups._NumCachedSets = 0;
        WebGPUCacheBindGroups._NumCachedSetsAfterPurge = 0;
        WebGPUCacheBindGroups.NumBindGroupsCreatedTotal = 0;
        WebGPUCacheBindGroups.NumBindGroupsCreatedLastFrame = 0;
        WebGPUCacheBindGroups.NumBindGroupsLookupLastFrame = 0;
        WebGPUCacheBindGroups.NumBindGroupsNoLookupLastFrame = 0;
        WebGPUCacheBindGroups._NumBindGroupsCreatedCurrentFrame = 0;
        WebGPUCacheBindGroups._NumBindGroupsLookupCurrentFrame = 0;
        WebGPUCacheBindGroups._NumBindGroupsNoLookupCurrentFrame = 0;
    }

    /**
     * Forgets the bind groups that use a buffer, as its id will never be bound again
     * @param buffer the buffer being released
     */
    public static ReleaseBuffer(buffer: DataBuffer): void {
        WebGPUCacheBindGroups._Release(buffer.uniqueId + BufferIdStart);
    }

    /**
     * Forgets the bind groups that use a texture id, as it will never be bound again
     * @param textureUniqueId the uniqueId of the texture being released or given a new id
     */
    public static ReleaseTexture(textureUniqueId: number): void {
        WebGPUCacheBindGroups._Release(textureUniqueId + TextureIdStart);
    }

    private static _Release(id: number): void {
        const releasedIds = WebGPUCacheBindGroups._ReleasedIds;
        releasedIds.add(id);
        // A purge walks the whole cache, so it waits until the releases and the sets created since the last purge are as many as the sets that purge kept
        if (releasedIds.size + WebGPUCacheBindGroups._NumCachedSets >= 2 * WebGPUCacheBindGroups._NumCachedSetsAfterPurge) {
            WebGPUCacheBindGroups._NumCachedSets = WebGPUCacheBindGroups._NumCachedSetsAfterPurge = WebGPUCacheBindGroups._Purge(WebGPUCacheBindGroups._Cache);
            releasedIds.clear();
        }
    }

    // Removes the branches keyed by a released id and returns the number of bind group sets left under the node
    private static _Purge(node: WebGPUBindGroupCacheNode): number {
        let numSets = node.bindGroups ? 1 : 0;
        for (const key in node.values) {
            if (WebGPUCacheBindGroups._ReleasedIds.has(+key)) {
                delete node.values[key];
            } else {
                numSets += WebGPUCacheBindGroups._Purge(node.values[key]);
            }
        }
        return numSets;
    }

    constructor(device: GPUDevice, cacheSampler: WebGPUCacheSampler, engine: WebGPUEngine) {
        this._device = device;
        this._cacheSampler = cacheSampler;
        this._engine = engine;
    }

    public endFrame(): void {
        WebGPUCacheBindGroups.NumBindGroupsCreatedLastFrame = WebGPUCacheBindGroups._NumBindGroupsCreatedCurrentFrame;
        WebGPUCacheBindGroups.NumBindGroupsLookupLastFrame = WebGPUCacheBindGroups._NumBindGroupsLookupCurrentFrame;
        WebGPUCacheBindGroups.NumBindGroupsNoLookupLastFrame = WebGPUCacheBindGroups._NumBindGroupsNoLookupCurrentFrame;
        WebGPUCacheBindGroups._NumBindGroupsCreatedCurrentFrame = 0;
        WebGPUCacheBindGroups._NumBindGroupsLookupCurrentFrame = 0;
        WebGPUCacheBindGroups._NumBindGroupsNoLookupCurrentFrame = 0;
    }

    /**
     * Cache is currently based on the uniform/storage buffers, samplers and textures used by the binding groups.
     * Note that all uniform buffers have an offset of 0 in Babylon and we don't have a use case where we would have the same buffer used with different capacity values:
     * that means we don't need to factor in the offset/size of the buffer in the cache, only the id
     * @param webgpuPipelineContext
     * @param drawContext
     * @param materialContext
     * @returns a bind group array, or null if an external texture can't be imported (its video has no frame, for example)
     */
    public getBindGroups(webgpuPipelineContext: WebGPUPipelineContext, drawContext: WebGPUDrawContext, materialContext: WebGPUMaterialContext): Nullable<GPUBindGroup[]> {
        let bindGroups: GPUBindGroup[] | undefined = undefined;
        let node = WebGPUCacheBindGroups._Cache;

        const cacheIsDisabled = this.disabled || materialContext.forceBindGroupCreation;
        if (!cacheIsDisabled) {
            if (!drawContext.isDirty(materialContext.updateId) && !materialContext.isDirty) {
                WebGPUCacheBindGroups._NumBindGroupsNoLookupCurrentFrame++;
                return drawContext.bindGroups!;
            }

            for (const bufferName of webgpuPipelineContext.shaderProcessingContext.bufferNames) {
                const uboId = (drawContext.buffers[bufferName]?.uniqueId ?? 0) + BufferIdStart;
                let nextNode = node.values[uboId];
                if (!nextNode) {
                    nextNode = new WebGPUBindGroupCacheNode();
                    node.values[uboId] = nextNode;
                }
                node = nextNode;
            }

            for (const samplerName of webgpuPipelineContext.shaderProcessingContext.samplerNames) {
                const samplerHashCode = materialContext.samplers[samplerName]?.hashCode ?? 0;
                let nextNode = node.values[samplerHashCode];
                if (!nextNode) {
                    nextNode = new WebGPUBindGroupCacheNode();
                    node.values[samplerHashCode] = nextNode;
                }
                node = nextNode;
            }

            for (const textureName of webgpuPipelineContext.shaderProcessingContext.textureNames) {
                const textureId = (materialContext.textures[textureName]?.texture?.uniqueId ?? 0) + TextureIdStart;
                let nextNode = node.values[textureId];
                if (!nextNode) {
                    nextNode = new WebGPUBindGroupCacheNode();
                    node.values[textureId] = nextNode;
                }
                node = nextNode;
            }

            bindGroups = node.bindGroups;
        }

        drawContext.resetIsDirty(materialContext.updateId);
        materialContext.isDirty = false;

        if (bindGroups) {
            drawContext.bindGroups = bindGroups;
            WebGPUCacheBindGroups._NumBindGroupsLookupCurrentFrame++;
            return bindGroups;
        }

        bindGroups = [];
        drawContext.bindGroups = bindGroups;

        if (!cacheIsDisabled) {
            node.bindGroups = bindGroups;
            WebGPUCacheBindGroups._NumCachedSets++;
        }

        WebGPUCacheBindGroups.NumBindGroupsCreatedTotal++;
        WebGPUCacheBindGroups._NumBindGroupsCreatedCurrentFrame++;

        const bindGroupLayouts = webgpuPipelineContext.bindGroupLayouts[materialContext.textureState];
        for (let i = 0; i < webgpuPipelineContext.shaderProcessingContext.bindGroupLayoutEntries.length; i++) {
            const setDefinition = webgpuPipelineContext.shaderProcessingContext.bindGroupLayoutEntries[i];

            const entries = webgpuPipelineContext.shaderProcessingContext.bindGroupEntries[i];
            let singleBuffer: GPUBufferBinding | undefined;
            for (let j = 0; j < setDefinition.length; j++) {
                const entry = webgpuPipelineContext.shaderProcessingContext.bindGroupLayoutEntries[i][j];
                const entryInfo = webgpuPipelineContext.shaderProcessingContext.bindGroupLayoutEntryInfo[i][entry.binding];
                const name = entryInfo.nameInArrayOfTexture ?? entryInfo.name;

                if (entry.sampler) {
                    const bindingInfo = materialContext.samplers[name];
                    if (bindingInfo) {
                        const sampler = bindingInfo.sampler;
                        if (!sampler) {
                            if (this._engine.dbgSanityChecks) {
                                Logger.Error(
                                    `Trying to bind a null sampler! entry=${JSON.stringify(entry)}, name=${name}, bindingInfo=${JSON.stringify(
                                        bindingInfo,
                                        (key: string, value: any) => (key === "texture" ? "<no dump>" : value)
                                    )}, materialContext.uniqueId=${materialContext.uniqueId}`,
                                    50
                                );
                            }
                            continue;
                        }
                        entries[j].resource = this._cacheSampler.getSampler(sampler, false, bindingInfo.hashCode, sampler.label);
                    } else {
                        Logger.Error(
                            `Sampler "${name}" not found in the material context. Make sure you bound it. entry=${JSON.stringify(entry)}, materialContext=${JSON.stringify(
                                materialContext,
                                (key: string, value: any) => (key === "texture" || key === "sampler" ? "<no dump>" : value)
                            )}`,
                            50
                        );
                    }
                } else if (entry.texture || entry.storageTexture) {
                    const bindingInfo = materialContext.textures[name];
                    if (bindingInfo) {
                        if (this._engine.dbgSanityChecks && bindingInfo.texture === null) {
                            Logger.Error(
                                `Trying to bind a null texture! name="${name}", entry=${JSON.stringify(entry)}, bindingInfo=${JSON.stringify(
                                    bindingInfo,
                                    (key: string, value: any) => (key === "texture" ? "<no dump>" : value)
                                )}, materialContext.uniqueId=${materialContext.uniqueId}`,
                                50
                            );
                            continue;
                        }
                        const hardwareTexture = (bindingInfo.texture as InternalTexture)._hardwareTexture as WebGPUHardwareTexture;

                        if (
                            this._engine.dbgSanityChecks &&
                            (!hardwareTexture || (entry.texture && !hardwareTexture.view) || (entry.storageTexture && !hardwareTexture.viewForWriting))
                        ) {
                            Logger.Error(
                                `Trying to bind a null gpu texture or view! entry=${JSON.stringify(entry)}, name=${name}, bindingInfo=${JSON.stringify(
                                    bindingInfo,
                                    (key: string, value: any) => (key === "texture" ? "<no dump>" : value)
                                )}, isReady=${bindingInfo.texture?.isReady}, materialContext.uniqueId=${materialContext.uniqueId}`,
                                50
                            );
                            continue;
                        }

                        entries[j].resource = entry.storageTexture ? hardwareTexture.viewForWriting! : hardwareTexture.view!;
                    } else {
                        Logger.Error(
                            `Texture "${name}" not found in the material context. Make sure you bound it (something like effect.setTexture("${name}", texture)). entry=${JSON.stringify(entry)}, materialContext=${JSON.stringify(
                                materialContext,
                                (key: string, value: any) => (key === "texture" || key === "sampler" ? "<no dump>" : value)
                            )}`,
                            50
                        );
                    }
                } else if (entry.externalTexture) {
                    const bindingInfo = materialContext.textures[name];
                    if (bindingInfo) {
                        if (this._engine.dbgSanityChecks && bindingInfo.texture === null) {
                            Logger.Error(
                                `Trying to bind a null external texture! entry=${JSON.stringify(entry)}, name=${name}, bindingInfo=${JSON.stringify(
                                    bindingInfo,
                                    (key: string, value: any) => (key === "texture" ? "<no dump>" : value)
                                )}, materialContext.uniqueId=${materialContext.uniqueId}`,
                                50
                            );
                            continue;
                        }
                        const externalTexture = (bindingInfo.texture as ExternalTexture).underlyingResource;

                        if (this._engine.dbgSanityChecks && !externalTexture) {
                            Logger.Error(
                                `Trying to bind a null gpu external texture! entry=${JSON.stringify(entry)}, name=${name}, bindingInfo=${JSON.stringify(
                                    bindingInfo,
                                    (key: string, value: any) => (key === "texture" ? "<no dump>" : value)
                                )}, isReady=${bindingInfo.texture?.isReady}, materialContext.uniqueId=${materialContext.uniqueId}`,
                                50
                            );
                            continue;
                        }

                        try {
                            entries[j].resource = this._device.importExternalTexture({ source: externalTexture });
                        } catch (e) {
                            // Only the import tells if the video has a frame: readyState is too low during a seek, when the last frame can still be imported,
                            // and high enough for a stream that was never played, which has none
                            Logger.Warn(`External texture "${name}" can't be imported, the draws that use it are skipped until it can be. ${e}`, 1);
                            return null;
                        }
                    } else {
                        Logger.Error(
                            `External texture "${name}" not found in the material context. Make sure you bound it. entry=${JSON.stringify(entry)}, materialContext=${JSON.stringify(
                                materialContext,
                                (key: string, value: any) => (key === "texture" || key === "sampler" ? "<no dump>" : value)
                            )}`,
                            50
                        );
                    }
                } else if (entry.buffer) {
                    const dataBuffer = drawContext.buffers[name];
                    if (dataBuffer) {
                        const webgpuBuffer = dataBuffer.underlyingResource as GPUBuffer;
                        const resource = entries[j].resource as GPUBufferBinding;
                        resource.buffer = webgpuBuffer;
                        resource.size = dataBuffer.capacity;
                        // A one-buffer group cannot hold an external texture, so it stays reusable when one forces bind group creation.
                        if (!this.disabled && setDefinition.length === 1) {
                            singleBuffer = resource;
                        }
                    } else {
                        Logger.Error(
                            `Can't find buffer "${name}" in the draw context. Make sure you bound it. entry=${JSON.stringify(entry)}, buffers=${JSON.stringify(drawContext.buffers)}, drawContext.uniqueId=${
                                drawContext.uniqueId
                            }`,
                            50
                        );
                    }
                }
            }

            const layout = bindGroupLayouts[i];
            bindGroups[i] = singleBuffer ? this._getSingleBufferGroup(layout, entries, singleBuffer) : this._device.createBindGroup({ layout, entries });
        }

        return bindGroups;
    }

    private _getSingleBufferGroup(layout: GPUBindGroupLayout, entries: GPUBindGroupEntry[], resource: GPUBufferBinding): GPUBindGroup {
        // The layout fixes the binding number, so the buffer range is all that can differ.
        const { buffer, offset, size } = resource;
        let recent = WebGPUCacheBindGroups._RecentBufferGroups.get(layout);
        if (!recent) {
            recent = [];
            WebGPUCacheBindGroups._RecentBufferGroups.set(layout, recent);
        }
        // The last slot holds the most recently used group, so a third buffer replaces the least recently used one.
        for (let slot = 0; slot < recent.length; ++slot) {
            const cached = recent[slot];
            if (cached.buffer === buffer && cached.offset === offset && cached.size === size) {
                if (slot === 0 && recent.length === 2) {
                    recent[0] = recent[1];
                    recent[1] = cached;
                }
                return cached.group;
            }
        }

        const group = this._device.createBindGroup({ layout, entries });
        if (recent.length === 2) {
            const record = recent[0];
            recent[0] = recent[1];
            recent[1] = record;
            record.buffer = buffer;
            record.offset = offset;
            record.size = size;
            record.group = group;
        } else {
            recent.push({ buffer, offset, size, group });
        }
        return group;
    }
}
