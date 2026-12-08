import { Constants } from "core/Engines/constants";

/** Minimal engine capability subset that decides the work-buffer attachment formats. */
export interface IWorkBufferFormatCaps {
    /** True when half-float render targets are supported */
    textureHalfFloatRender?: boolean;
    /** True when full-float render targets are supported */
    textureFloatRender?: boolean;
}

/**
 * Selects the attachment types used by the work buffer targets. Shared by allocation and memory sizing so both always agree.
 * @param caps engine capabilities
 * @returns types of the covariance (covA/covB), colors and rotation attachments
 */
export function GetWorkBufferAttachmentTypes(caps: IWorkBufferFormatCaps): { cov: number; color: number; rotation: number } {
    const half = !!caps.textureHalfFloatRender;
    return {
        cov: half ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_FLOAT,
        // Prefer half float, then float; 8-bit is a last resort that cannot hold SOG v3 opacity above 1
        color: half ? Constants.TEXTURETYPE_HALF_FLOAT : caps.textureFloatRender ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE,
        rotation: half ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_FLOAT,
    };
}

const RgbaBytesPerTexel = (type: number): number => (type === Constants.TEXTURETYPE_FLOAT ? 16 : type === Constants.TEXTURETYPE_HALF_FLOAT ? 8 : 4);

/**
 * GPU bytes one splat occupies in the work-buffer targets, from the same formats used to allocate them.
 * @param caps engine capabilities
 * @param shTextureCount number of packed-u32 SH textures (RGBA32UI, 16 bytes each)
 * @param rotationScale true when the three rotation/scale attachments exist
 * @returns bytes per splat across centers, covA, covB, colors, SH and rotation/scale
 */
export function GetWorkBufferGpuBytesPerSplat(caps: IWorkBufferFormatCaps, shTextureCount: number, rotationScale: boolean): number {
    const types = GetWorkBufferAttachmentTypes(caps);
    const core = 16 + 2 * RgbaBytesPerTexel(types.cov) + RgbaBytesPerTexel(types.color);
    return core + shTextureCount * 16 + (rotationScale ? 3 * RgbaBytesPerTexel(types.rotation) : 0);
}
