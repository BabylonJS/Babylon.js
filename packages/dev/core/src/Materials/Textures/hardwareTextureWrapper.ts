/** @internal */
export interface IHardwareTextureWrapper {
    underlyingResource: any;
    /** Whether the hardware texture stores texels in compressed blocks. */
    readonly isCompressed?: boolean;
    /** Number of mip levels in the underlying resource, when the backend exposes it. */
    readonly mipLevelCount?: number;
    /** Whether reading pixels from this texture already decodes its sRGB channels. */
    readonly readPixelsInLinearSpace?: boolean;

    set(hardwareTexture: any): void;
    setUsage(textureSource: number, generateMipMaps: boolean, is2DArray: boolean, isCube: boolean, is3D: boolean, width: number, height: number, depth: number): void;
    reset(): void;
    release(): void;
}
