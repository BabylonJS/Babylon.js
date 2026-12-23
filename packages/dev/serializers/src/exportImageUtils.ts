import { ImageMimeType } from "babylonjs-gltf2interface";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { Clamp } from "core/Maths/math.scalar.functions";
import { GetMimeType } from "core/Misc/fileTools";
import { WhenTextureReadyAsync } from "core/Misc/textureTools";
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
 * @param internalTexture the internal texture of the texture to read the image data of, its current one by default
 * @param rejectOnLoadError whether to reject when the image data fails to load, rather than return null, so that a failed
 * request can be told apart from a texture without cached image data
 * @param loadFileAsync loads the image file of a URL, Tools.LoadFileAsync by default
 * @returns image data and mime type if found; null otherwise
 */
export async function GetCachedImageAsync(
    babylonTexture: BaseTexture,
    internalTexture: Nullable<InternalTexture> = babylonTexture.getInternalTexture(),
    rejectOnLoadError = false,
    loadFileAsync: (url: string) => Promise<ArrayBuffer> = async (url) => await Tools.LoadFileAsync(url)
): Promise<Nullable<{ data: ArrayBuffer; mimeType: string }>> {
    if (!internalTexture || internalTexture.source !== InternalTextureSource.Url) {
        return null;
    }
    if (internalTexture.invertY) {
        // On a real engine, the GPU has the texture stored flipped (UNPACK_FLIP_Y_WEBGL),
        // while the glTF loader uploads with invertY=false. Falling back to GPU readback
        // produces bytes that round-trip correctly. NullEngine has no GPU readback path,
        // so the cached URL bytes are the only option.
        const engine = internalTexture.getEngine();
        if (!(engine instanceof NullEngine)) {
            return null;
        }
    }

    const buffer = internalTexture._buffer;

    let data;
    let mimeType = (babylonTexture as Texture).mimeType;

    try {
        if (!buffer) {
            data = await loadFileAsync(internalTexture.url);
            mimeType = GetMimeType(internalTexture.url) || mimeType;
        } else if (ArrayBuffer.isView(buffer)) {
            data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
        } else if (buffer instanceof ArrayBuffer) {
            data = buffer;
        } else if (buffer instanceof Blob) {
            data = await buffer.arrayBuffer();
            mimeType = buffer.type || mimeType;
        } else if (typeof buffer === "string") {
            data = await loadFileAsync(buffer);
            mimeType = GetMimeType(buffer) || mimeType;
        } else if (typeof HTMLImageElement !== "undefined" && buffer instanceof HTMLImageElement) {
            data = await loadFileAsync(buffer.src);
            mimeType = GetMimeType(buffer.src) || mimeType;
        }
    } catch (error) {
        if (rejectOnLoadError) {
            throw error;
        }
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

/** Whether each compressed format stores sRGB, built when first needed */
let CompressedFormats: Nullable<Map<number, boolean>> = null;

/**
 * Whether a texture format is compressed, and if so whether it stores sRGB
 * @param format the texture format
 * @returns undefined for an uncompressed format, otherwise whether the compressed format stores sRGB
 */
function IsCompressedSRGBFormat(format: number): boolean | undefined {
    // The TEXTUREFORMAT_COMPRESSED_* constants, of which the compressed sRGB formats, which the readback restores as sRGB, are the
    // TEXTUREFORMAT_COMPRESSED_SRGB* ones, and the PVRTC formats, which have no constant
    CompressedFormats ??= new Map([
        ...Object.entries(Constants)
            .filter(([name]) => name.startsWith("TEXTUREFORMAT_COMPRESSED_"))
            .map(([name, format]) => [format as number, name.startsWith("TEXTUREFORMAT_COMPRESSED_SRGB")] as const),
        [0x8c00, false],
        [0x8c02, false],
    ]);
    return CompressedFormats.get(format);
}

/**
 * Whether a texture is stored compressed, and if so whether it stores sRGB.
 * @param texture the texture
 * @returns undefined for a texture that is not stored compressed, otherwise whether it stores sRGB
 */
function IsCompressedSRGBTexture(texture: BaseTexture): boolean | undefined {
    // The engine records the format of compressed texels when it uploads them, which a DDS file or a raw texture uploaded
    // with a separate compression does not record as the texture's format
    const uploadedCompressedFormat = texture.getInternalTexture()?._uploadedCompressedFormat;
    return uploadedCompressedFormat != null ? !!IsCompressedSRGBFormat(uploadedCompressedFormat) : IsCompressedSRGBFormat(texture.textureFormat);
}

/**
 * Whether a texture stores sRGB-encoded color: in gamma space, in an sRGB buffer, or in an sRGB format, which the
 * texture readback classifies alike.
 * @param texture the texture
 * @param internalTexture the image of the texture to check, its current one by default. Another image, which the texture
 * had before it was given its current one, keeps the gamma space it was given, the texture's by default, and its own
 * sRGB buffer and format.
 * @returns true if the texture stores sRGB
 */
export function StoresSRGB(texture: BaseTexture, internalTexture: Nullable<InternalTexture> = texture.getInternalTexture()): boolean {
    if (internalTexture && internalTexture !== texture.getInternalTexture()) {
        const format = internalTexture._uploadedCompressedFormat ?? internalTexture.format;
        return (internalTexture._gammaSpace ?? texture.gammaSpace) || internalTexture._useSRGBBuffer || !!IsCompressedSRGBFormat(format);
    }
    return texture.gammaSpace || StoresHardwareSRGB(texture);
}

/**
 * Whether a texture stores sRGB-encoded color that the GPU decodes as it samples it: in an sRGB buffer, or in an sRGB
 * format. Its texels are read back as stored, still encoded.
 * @param texture the texture
 * @returns true if the GPU decodes the texture from sRGB
 */
export function StoresHardwareSRGB(texture: BaseTexture): boolean {
    return !!texture.getInternalTexture()?._useSRGBBuffer || !!IsCompressedSRGBTexture(texture);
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

/** The linear byte of each sRGB byte, built when first needed */
let SRGBToLinearBytes: Nullable<Uint8Array> = null;

/**
 * Decodes an sRGB-encoded byte to the linear byte the GPU samples, with the exact sRGB transfer function.
 * @param byte sRGB-encoded byte
 * @returns linear byte
 */
export function DecodeSRGBByte(byte: number): number {
    SRGBToLinearBytes ??= Uint8Array.from({ length: 256 }, (_, value) => {
        const encoded = value / 255;
        return Math.round((encoded <= 0.04045 ? encoded / 12.92 : Math.pow((encoded + 0.055) / 1.055, 2.4)) * 255);
    });
    return SRGBToLinearBytes[byte];
}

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

/** The sRGB byte of each byte encoded with the display gamma, built when first needed */
let DisplayGammaToSRGBBytes: Nullable<Uint8Array> = null;

/**
 * Encodes the RGB of RGBA texels that were read back encoded with the display gamma, as GetTextureDataAsync previews linear
 * texels it renders to read them (an approximate gamma of 2.2), as sRGB with the exact transfer function, and keeps their
 * alpha. The display gamma keeps the precision of dark values that quantizing linear values to bytes loses: the result is
 * within one level of encoding the linear values themselves.
 * @param texels RGBA bytes with the display gamma, re-encoded in place
 */
export function EncodeDisplayGammaRGBAsSRGB(texels: Uint8Array): void {
    const table = (DisplayGammaToSRGBBytes ??= Uint8Array.from({ length: 256 }, (_, byte) => Math.round(LinearToSRGB(Math.pow(byte / 255, 2.2)) * 255)));
    for (let i = 0; i < texels.length; i++) {
        if (i % 4 !== 3) {
            texels[i] = table[texels[i]];
        }
    }
}

/**
 * Gets why the texels of a loaded texture cannot be read back directly, without drawing. The export as stored would read
 * them back by drawing them, which changes the engine's state, or into a zero-filled buffer.
 * @param texture the texture, which has an internal texture
 * @returns the reason, or null if its texels can be read back directly
 */
export function GetUnreadableTexelsReason(texture: BaseTexture): Nullable<string> {
    const internalTexture = texture.getInternalTexture()!;
    // readPixels reads the first face of a cube or layer of an array, as the export as stored does, but cannot select a slice of a 3D texture
    if (texture.is3D || internalTexture.is3D) {
        return "the texels of a 3D texture cannot be read back without drawing";
    }
    // Compressed texels could only be read back by drawing them, which would change the engine's state
    if (IsCompressedSRGBTexture(texture) !== undefined) {
        return "its compressed texels cannot be read back without drawing";
    }
    // WebGPU and Babylon Native, which has no WebGL context, read every format back.
    const engine = internalTexture.getEngine();
    if (engine.isWebGPU || !(engine as { _gl?: unknown })._gl) {
        return null;
    }
    // WebGL reads texels back from a framebuffer, as RGBA bytes for a byte texture and as RGBA floats for any other type, and
    // leaves the buffer zero-filled if it cannot. It reads back byte textures, and float ones it can render to (packed
    // R11F_G11F_B10F ones included), in the formats it renders to: RGBA, RGB for bytes and R11F_G11F_B10F, and on WebGL 2 also
    // R and RG. Luminance and alpha formats, RGB float ones, and the other packed types and the integer ones, which cannot be
    // read back as floats, are not.
    const textureType = texture.textureType;
    const format = texture.textureFormat;
    const caps = engine.getCaps();
    const isPackedFloat = textureType === Constants.TEXTURETYPE_UNSIGNED_INT_10F_11F_11F_REV;
    const isFloat = textureType === Constants.TEXTURETYPE_FLOAT || textureType === Constants.TEXTURETYPE_HALF_FLOAT || isPackedFloat;
    const readableType =
        textureType === Constants.TEXTURETYPE_UNSIGNED_BYTE ||
        (textureType === Constants.TEXTURETYPE_FLOAT && caps.textureFloatRender) ||
        (textureType === Constants.TEXTURETYPE_HALF_FLOAT && caps.textureHalfFloatRender) ||
        (isPackedFloat && caps.rg11b10ufColorRenderable);
    const readableFormat =
        format === Constants.TEXTUREFORMAT_RGBA ||
        (format === Constants.TEXTUREFORMAT_RGB && (!isFloat || isPackedFloat)) ||
        ((format === Constants.TEXTUREFORMAT_R || format === Constants.TEXTUREFORMAT_RG) && engine.version > 1);
    if (!readableType || !readableFormat) {
        return `its ${isFloat ? "float " : ""}texels cannot be read back on this engine`;
    }
    return null;
}

/**
 * The error with which a readback rejects if the texture's image is replaced before its texels are read
 */
export class TextureSourceChangedError extends Error {
    /**
     * Creates the error
     */
    constructor() {
        super("its image was replaced while it was read back");
    }
}

/**
 * The RGBA bytes of a texture's first level, with the size of the source they were read from
 */
export interface ITexelsReadBack {
    /** The RGBA bytes */
    texels: Uint8Array;
    /** The width of the source */
    width: number;
    /** The height of the source */
    height: number;
}

/**
 * Reads back the texels of a texture's first level directly, never by drawing, once the texture is ready.
 * @param texture the texture to read
 * @param internalTexture the source to read: if the texture has another one once it is ready or once its texels are read, the
 * readback rejects with a TextureSourceChangedError
 * @returns the texels, as bytes or floats, their number of channels, and the size of the source they were read from
 */
async function ReadTexelsAsync(
    texture: BaseTexture,
    internalTexture?: InternalTexture
): Promise<{ pixels: Uint8Array | Float32Array; channels: number; width: number; height: number }> {
    await WhenTextureReadyAsync(texture);
    if (internalTexture && texture.getInternalTexture() !== internalTexture) {
        throw new TextureSourceChangedError();
    }
    const unreadable = GetUnreadableTexelsReason(texture);
    if (unreadable) {
        throw new Error(unreadable);
    }

    // readPixels reads the texture's current source before it waits, so the size and texels are those of one source
    const { width, height } = texture.getSize();
    const data = await texture.readPixels(0, 0, null, true, false, 0, 0, width, height);
    // Texture.replaceImage can give the texture another source while its texels are read back, which the caller checks in turn
    if (internalTexture && texture.getInternalTexture() !== internalTexture) {
        throw new TextureSourceChangedError();
    }
    if (!(data instanceof Uint8Array || data instanceof Float32Array)) {
        throw new Error("its texels could not be read back");
    }
    const channels = data.length / (width * height);
    if (channels !== 1 && channels !== 2 && channels !== 3 && channels !== 4) {
        throw new Error(`its texels were read back with ${channels} channels`);
    }
    return { pixels: data, channels, width, height };
}

/**
 * Reads the texels of a texture that stores linear RGB, with the RGB encoded as sRGB and the alpha unchanged.
 * The texels are read back directly, never by drawing, so a texture that cannot be read back that way is rejected.
 * @param texture the texture to read
 * @param internalTexture the source to read: if the texture has another one once it is ready, the readback rejects with a TextureSourceChangedError
 * @returns RGBA bytes of the texture's first level, with the size of the source they were read from
 */
export async function ReadTexelsAsSRGBAsync(texture: BaseTexture, internalTexture?: InternalTexture): Promise<ITexelsReadBack> {
    const read = await ReadTexelsAsync(texture, internalTexture);
    let pixels = read.pixels;
    const channels = read.channels;
    // WebGPU reads R and RG textures back with fewer channels, which sample as 0 for green and blue and 1 for alpha. They are
    // expanded before float texels are quantized to bytes.
    if (channels !== 4) {
        const pixelCount = pixels.length / channels;
        const rgba = pixels instanceof Float32Array ? new Float32Array(pixelCount * 4) : new Uint8Array(pixelCount * 4);
        const one = pixels instanceof Float32Array ? 1 : 255;
        for (let i = 0; i < rgba.length; i++) {
            const channel = i % 4;
            rgba[i] = channel < channels ? pixels[(i >> 2) * channels + channel] : channel === 3 ? one : 0;
        }
        pixels = rgba;
    }

    const texels = EncodeLinearRGBAsSRGB(pixels);
    SwapReadBackBGRA(texture, texels);
    return { texels, width: read.width, height: read.height };
}

/**
 * Puts RGBA bytes read back directly from a texture in RGBA order: WebGPU reads BGRA textures back in storage order, as the
 * KTX2 encoder also handles.
 * @param texture the texture the texels were read back from
 * @param texels RGBA bytes, reordered in place
 */
export function SwapReadBackBGRA(texture: BaseTexture, texels: Uint8Array): void {
    if (texture.textureFormat === Constants.TEXTUREFORMAT_BGRA && texture.getInternalTexture()!.getEngine().isWebGPU) {
        for (let i = 0; i < texels.length; i += 4) {
            const blue = texels[i];
            texels[i] = texels[i + 2];
            texels[i + 2] = blue;
        }
    }
}

/**
 * Reads the texels of a texture as stored, as RGBA bytes, the way GetTextureDataAsync reads a texture it can read directly.
 * The texels are read back directly, never by drawing, so a texture that cannot be read back that way is rejected.
 * @param texture the texture to read
 * @param internalTexture the source to read: if the texture has another one once it is ready, the readback rejects with a TextureSourceChangedError
 * @returns RGBA bytes of the texture's first level, with the size of the source they were read from
 */
export async function ReadTexelsAsStoredAsync(texture: BaseTexture, internalTexture?: InternalTexture): Promise<ITexelsReadBack> {
    const { pixels, channels, width, height } = await ReadTexelsAsync(texture, internalTexture);
    const bytes = pixels instanceof Float32Array ? Uint8Array.from(pixels, (value) => Math.round(Clamp(value) * 255)) : pixels;
    if (channels === 4) {
        return { texels: bytes, width, height };
    }
    // As GetTextureDataAsync previews them: one channel as gray, and missing channels as 0 with an opaque alpha
    const pixelCount = bytes.length / channels;
    const rgba = new Uint8Array(pixelCount * 4);
    for (let pixel = 0; pixel < pixelCount; pixel++) {
        const source = pixel * channels;
        rgba[pixel * 4] = bytes[source];
        rgba[pixel * 4 + 1] = channels === 1 ? bytes[source] : bytes[source + 1];
        rgba[pixel * 4 + 2] = channels === 1 ? bytes[source] : channels === 3 ? bytes[source + 2] : 0;
        rgba[pixel * 4 + 3] = 255;
    }
    return { texels: rgba, width, height };
}
