import { Constants } from "core/Engines/constants";

/**
 * Checks if a given format is a depth texture format
 * @param format Format to check
 * @returns True if the format is a depth texture format
 */
export function IsDepthTexture(format: number): boolean {
    return (
        format === Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 ||
        format === Constants.TEXTUREFORMAT_DEPTH32_FLOAT ||
        format === Constants.TEXTUREFORMAT_DEPTH16 ||
        format === Constants.TEXTUREFORMAT_DEPTH24 ||
        format === Constants.TEXTUREFORMAT_DEPTH24UNORM_STENCIL8 ||
        format === Constants.TEXTUREFORMAT_DEPTH32FLOAT_STENCIL8 ||
        format === Constants.TEXTUREFORMAT_STENCIL8
    );
}

/**
 * Checks if a given format stores integer color components.
 * @param format Format to check
 * @returns True if the format is an integer color format
 * @internal
 */
export function IsIntegerTextureFormat(format: number): boolean {
    return (
        format === Constants.TEXTUREFORMAT_RED_INTEGER ||
        format === Constants.TEXTUREFORMAT_RG_INTEGER ||
        format === Constants.TEXTUREFORMAT_RGB_INTEGER ||
        format === Constants.TEXTUREFORMAT_RGBA_INTEGER
    );
}

/**
 * Checks whether an integer texture type stores unsigned values.
 * @param type Texture type to check
 * @returns True for unsigned scalar and packed integer texture types
 * @internal
 */
export function IsUnsignedIntegerTextureType(type: number): boolean {
    return (
        type === Constants.TEXTURETYPE_UNSIGNED_BYTE ||
        type === Constants.TEXTURETYPE_UNSIGNED_SHORT ||
        type === Constants.TEXTURETYPE_UNSIGNED_INTEGER ||
        type === Constants.TEXTURETYPE_UNSIGNED_INT_2_10_10_10_REV
    );
}

/**
 * Gets the type of a depth texture for a given format
 * @param format Format of the texture
 * @returns The type of the depth texture
 */
export function GetTypeForDepthTexture(format: number): number {
    switch (format) {
        case Constants.TEXTUREFORMAT_DEPTH24_STENCIL8:
        case Constants.TEXTUREFORMAT_DEPTH24UNORM_STENCIL8:
        case Constants.TEXTUREFORMAT_DEPTH32FLOAT_STENCIL8:
        case Constants.TEXTUREFORMAT_DEPTH32_FLOAT:
        case Constants.TEXTUREFORMAT_DEPTH24:
            return Constants.TEXTURETYPE_FLOAT;
        case Constants.TEXTUREFORMAT_DEPTH16:
            return Constants.TEXTURETYPE_UNSIGNED_SHORT;
        case Constants.TEXTUREFORMAT_STENCIL8:
            return Constants.TEXTURETYPE_UNSIGNED_BYTE;
    }

    return Constants.TEXTURETYPE_UNSIGNED_BYTE;
}

/**
 * Checks if a given format has a stencil aspect
 * @param format Format to check
 * @returns True if the format has a stencil aspect
 */
export function HasStencilAspect(format: number): boolean {
    return (
        format === Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 ||
        format === Constants.TEXTUREFORMAT_DEPTH24UNORM_STENCIL8 ||
        format === Constants.TEXTUREFORMAT_DEPTH32FLOAT_STENCIL8 ||
        format === Constants.TEXTUREFORMAT_STENCIL8
    );
}

/**
 * Gets the bytes per sample a set of color attachments costs against the WebGPU limit maxColorAttachmentBytesPerSample
 * @param types Texture types of the attachments, in attachment order
 * @param formats Texture formats of the attachments, in attachment order
 * @returns The number of bytes per sample
 * @internal
 */
export function GetColorAttachmentBytesPerSample(types: number[], formats: number[]): number {
    // https://www.w3.org/TR/webgpu/#abstract-opdef-calculating-color-attachment-bytes-per-sample
    let total = 0;
    for (let i = 0; i < types.length; i++) {
        const type = types[i];
        const format = formats[i];
        let alignment = 4;
        // rgb10a2 and rg11b10ufloat
        let cost = 8;
        if (type !== Constants.TEXTURETYPE_UNSIGNED_INT_2_10_10_10_REV && type !== Constants.TEXTURETYPE_UNSIGNED_INT_10F_11F_11F_REV) {
            if (type === Constants.TEXTURETYPE_UNSIGNED_BYTE || type === Constants.TEXTURETYPE_BYTE) {
                alignment = 1;
            } else if (type === Constants.TEXTURETYPE_HALF_FLOAT || type === Constants.TEXTURETYPE_SHORT || type === Constants.TEXTURETYPE_UNSIGNED_SHORT) {
                alignment = 2;
            }
            let channels = 4;
            if (format === Constants.TEXTUREFORMAT_RED || format === Constants.TEXTUREFORMAT_RED_INTEGER) {
                channels = 1;
            } else if (format === Constants.TEXTUREFORMAT_RG || format === Constants.TEXTUREFORMAT_RG_INTEGER) {
                channels = 2;
            }
            // The normalized 8 bit formats of four channels cost twice their size
            cost = alignment === 1 && channels === 4 && format !== Constants.TEXTUREFORMAT_RGBA_INTEGER ? 8 : alignment * channels;
        }
        total = Math.ceil(total / alignment) * alignment + cost;
    }
    return total;
}
