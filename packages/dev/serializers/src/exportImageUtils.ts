import { ImageMimeType } from "babylonjs-gltf2interface";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { Clamp } from "core/Maths/math.scalar.functions";
import { GetMimeType } from "core/Misc/fileTools";
import { GetTextureDataAsync, WhenTextureReadyAsync } from "core/Misc/textureTools";
import { Tools } from "core/Misc/tools";
import { type Nullable } from "core/types";

export function GetFileExtensionFromMimeType(mimeType: ImageMimeType): string {
    switch (mimeType) {
        case ImageMimeType.JPEG:
            return ".jpg";
        case ImageMimeType.PNG:
            return ".png";
        case ImageMimeType.WEBP:
            return ".webp";
        case ImageMimeType.AVIF:
            return ".avif";
        case ImageMimeType.KTX2:
            return ".ktx2";
    }
}

/**
 * Gets cached image data from a texture's internal buffer, if available.
 * @param babylonTexture texture to check for cached image data
 * @returns image data and mime type if found; null otherwise
 */
export async function GetCachedImageAsync(babylonTexture: BaseTexture): Promise<Nullable<{ data: ArrayBuffer; mimeType: string }>> {
    const internalTexture = babylonTexture.getInternalTexture();
    if (!internalTexture || internalTexture.source !== InternalTextureSource.Url) {
        return null;
    }
    if (internalTexture.invertY) {
        // On a real engine, the GPU has the texture stored flipped (UNPACK_FLIP_Y_WEBGL),
        // while the glTF loader uploads with invertY=false. Falling back to GPU readback
        // produces bytes that round-trip correctly. NullEngine has no GPU readback path,
        // so the cached URL bytes are the only option.
        const engine = babylonTexture.getScene()?.getEngine();
        if (!(engine instanceof NullEngine)) {
            return null;
        }
    }

    const buffer = internalTexture._buffer;

    let data;
    let mimeType = (babylonTexture as Texture).mimeType;

    try {
        if (!buffer) {
            data = await Tools.LoadFileAsync(internalTexture.url);
            mimeType = GetMimeType(internalTexture.url) || mimeType;
        } else if (ArrayBuffer.isView(buffer)) {
            data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
        } else if (buffer instanceof ArrayBuffer) {
            data = buffer;
        } else if (buffer instanceof Blob) {
            data = await buffer.arrayBuffer();
            mimeType = buffer.type || mimeType;
        } else if (typeof buffer === "string") {
            data = await Tools.LoadFileAsync(buffer);
            mimeType = GetMimeType(buffer) || mimeType;
        } else if (typeof HTMLImageElement !== "undefined" && buffer instanceof HTMLImageElement) {
            data = await Tools.LoadFileAsync(buffer.src);
            mimeType = GetMimeType(buffer.src) || mimeType;
        }
    } catch {
        return null;
    }

    if (data && !mimeType && internalTexture.url) {
        const dataUriMatch = internalTexture.url.match(/^data:([^;,]+)/);
        mimeType = dataUriMatch ? dataUriMatch[1] : GetMimeType(internalTexture.url);
    }

    if (data && mimeType) {
        return { data, mimeType };
    }

    return null;
}

/** The compressed sRGB formats, built when first needed */
let SRGBFormats: Nullable<Set<number>> = null;

/**
 * Whether a texture stores sRGB-encoded color: in gamma space, in an sRGB buffer, or in an sRGB format, which the
 * texture readback classifies alike.
 * @param texture the texture
 * @returns true if the texture stores sRGB
 */
export function StoresSRGB(texture: BaseTexture): boolean {
    // The compressed sRGB formats, which the readback restores as sRGB, are the TEXTUREFORMAT_COMPRESSED_SRGB* constants
    SRGBFormats ??= new Set(
        Object.entries(Constants)
            .filter(([name]) => name.startsWith("TEXTUREFORMAT_COMPRESSED_SRGB"))
            .map(([, format]) => format as number)
    );
    return texture.gammaSpace || !!texture.getInternalTexture()?._useSRGBBuffer || SRGBFormats.has(texture.textureFormat);
}

/**
 * Encodes a linear color channel value as sRGB, with the exact sRGB transfer function.
 * @param value linear value in [0, 1]
 * @returns sRGB-encoded value in [0, 1]
 */
function LinearToSRGB(value: number): number {
    return value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
}

/** The sRGB byte of each linear byte, built when first needed */
let LinearToSRGBBytes: Nullable<Uint8Array> = null;

/**
 * Encodes the RGB of RGBA texels that store linear values as sRGB, and keeps their alpha.
 * Float texels are encoded before they are quantized to bytes, so that dark values keep their precision.
 * @param pixels RGBA texels, as bytes or as floats in [0, 1]
 * @returns RGBA bytes with sRGB-encoded RGB and unchanged alpha
 */
export function EncodeLinearRGBAsSRGB(pixels: Uint8Array | Float32Array): Uint8Array {
    const result = new Uint8Array(pixels.length);
    if (pixels instanceof Float32Array) {
        for (let i = 0; i < pixels.length; i++) {
            const value = Clamp(pixels[i]);
            result[i] = Math.round((i % 4 === 3 ? value : LinearToSRGB(value)) * 255);
        }
        return result;
    }

    const table = (LinearToSRGBBytes ??= Uint8Array.from({ length: 256 }, (_, byte) => Math.round(LinearToSRGB(byte / 255) * 255)));
    for (let i = 0; i < pixels.length; i++) {
        result[i] = i % 4 === 3 ? pixels[i] : table[pixels[i]];
    }
    return result;
}

/**
 * Reads the texels of a texture that stores linear RGB, with the RGB encoded as sRGB and the alpha unchanged.
 * @param texture the texture to read
 * @returns RGBA bytes of the texture's first level
 */
export async function ReadTexelsAsSRGBAsync(texture: BaseTexture): Promise<Uint8Array> {
    await WhenTextureReadyAsync(texture);
    const textureType = texture.textureType;
    if (textureType === Constants.TEXTURETYPE_FLOAT || textureType === Constants.TEXTURETYPE_HALF_FLOAT) {
        // Encode float texels as read, rather than after they are quantized to bytes
        const { width, height } = texture.getSize();
        const pixels = await texture.readPixels(0, 0, null, true, false, 0, 0, width, height);
        if (pixels instanceof Float32Array && pixels.length === width * height * 4) {
            return EncodeLinearRGBAsSRGB(pixels);
        }
    }
    // Read the texels as stored, without the display gamma a render target readback otherwise applies to a linear texture
    const texels = EncodeLinearRGBAsSRGB(await GetTextureDataAsync(texture, undefined, undefined, 0, 0, false, 0, false));
    // WebGPU reads BGRA textures back in storage order, as the KTX2 encoder also handles
    if (texture.textureFormat === Constants.TEXTUREFORMAT_BGRA && texture.getInternalTexture()?.getEngine().isWebGPU) {
        for (let i = 0; i < texels.length; i += 4) {
            const blue = texels[i];
            texels[i] = texels[i + 2];
            texels[i + 2] = blue;
        }
    }
    return texels;
}
