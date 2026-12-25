import { type AbstractEngine } from "../Engines/abstractEngine.pure";
import { Constants } from "../Engines/constants";
import { RawTexture } from "../Materials/Textures/rawTexture";
import { Texture } from "../Materials/Textures/texture.pure";

const _MeshBlendTextureSize = 128;
// The seed of each channel. The first two are the ones mesh blending has always used, so its noise doesn't change.
const _ChannelSeeds = [0x68bc21eb, 0x2f6e2b1d, 0x5bd1e995];
const _BlueNoiseData = /*#__PURE__*/ new Map<string, Uint8Array>();

function _HashPixel(x: number, y: number, seed: number): number {
    let value = Math.imul(x ^ seed, 0x45d9f3b) ^ Math.imul(y + seed, 0x119de1f3);
    value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
    value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
    return ((value ^ (value >>> 16)) >>> 0) / 0x100000000;
}

function _FillBlueNoiseChannel(data: Uint8Array, size: number, stride: number, channel: number, seed: number): void {
    const pixelCount = size * size;
    const whiteNoise = new Float32Array(pixelCount);
    const highPassNoise = new Float32Array(pixelCount);
    const rankedIndices = new Array<number>(pixelCount);

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const index = y * size + x;
            whiteNoise[index] = _HashPixel(x, y, seed);
            rankedIndices[index] = index;
        }
    }

    for (let y = 0; y < size; y++) {
        const previousY = (y - 1) & (size - 1);
        const nextY = (y + 1) & (size - 1);
        for (let x = 0; x < size; x++) {
            const previousX = (x - 1) & (size - 1);
            const nextX = (x + 1) & (size - 1);
            const index = y * size + x;
            const neighborAverage =
                (whiteNoise[y * size + previousX] +
                    whiteNoise[y * size + nextX] +
                    whiteNoise[previousY * size + x] +
                    whiteNoise[nextY * size + x] +
                    whiteNoise[previousY * size + previousX] +
                    whiteNoise[previousY * size + nextX] +
                    whiteNoise[nextY * size + previousX] +
                    whiteNoise[nextY * size + nextX]) *
                0.125;
            highPassNoise[index] = whiteNoise[index] - neighborAverage;
        }
    }

    // Ranking the toroidal high-pass signal preserves its spectral shape while restoring a uniform byte distribution.
    rankedIndices.sort((left, right) => highPassNoise[left] - highPassNoise[right] || left - right);
    for (let rank = 0; rank < pixelCount; rank++) {
        data[rankedIndices[rank] * stride + channel] = Math.floor((rank * 256) / pixelCount);
    }
}

/**
 * Gets deterministic, tileable blue-noise byte data, with an independent noise in each channel. The data is generated once
 * for each layout and shared.
 * @param size The width and height in pixels, a power of two.
 * @param channelCount The number of channels that hold noise, from 1 to 3.
 * @param stride The number of bytes of each pixel. Bytes past the noise channels are 0.
 * @returns The shared blue-noise byte data.
 * @internal
 */
export function _GetBlueNoiseData(size: number, channelCount: number, stride = channelCount): Uint8Array {
    const key = `${size}:${channelCount}:${stride}`;
    let data = _BlueNoiseData.get(key);
    if (!data) {
        data = new Uint8Array(size * size * stride);
        for (let channel = 0; channel < channelCount; channel++) {
            _FillBlueNoiseChannel(data, size, stride, channel, _ChannelSeeds[channel]);
        }
        _BlueNoiseData.set(key, data);
    }
    return data;
}

/**
 * Gets the deterministic RG8 blue-noise data used by mesh blending.
 * @returns The shared blue-noise byte data.
 * @internal
 */
export function _GetMeshBlendBlueNoiseData(): Uint8Array {
    return _GetBlueNoiseData(_MeshBlendTextureSize, 2);
}

/**
 * Creates a deterministic, tileable blue-noise texture, sampled with nearest filtering and repeated.
 * @param engine Engine that owns the texture.
 * @param size The width and height in pixels, a power of two.
 * @param channelCount The number of channels that hold noise: 2 in an RG8 texture, or 3 in an RGBA8 texture whose alpha is 0.
 * @param name The name of the texture.
 * @returns The blue-noise texture.
 * @internal
 */
export function _CreateBlueNoiseTexture(engine: AbstractEngine, size: number, channelCount: 2 | 3, name: string): RawTexture {
    const texture = new RawTexture(
        channelCount === 2 ? _GetBlueNoiseData(size, 2) : _GetBlueNoiseData(size, 3, 4),
        size,
        size,
        channelCount === 2 ? Constants.TEXTUREFORMAT_RG : Constants.TEXTUREFORMAT_RGBA,
        engine,
        false,
        false,
        Constants.TEXTURE_NEAREST_SAMPLINGMODE,
        Constants.TEXTURETYPE_UNSIGNED_BYTE
    );
    texture.name = name;
    texture.wrapU = Texture.WRAP_ADDRESSMODE;
    texture.wrapV = Texture.WRAP_ADDRESSMODE;
    return texture;
}

/**
 * Creates the deterministic, spatially stable RG8 blue-noise texture used by mesh blending.
 * @param engine Engine that owns the texture.
 * @returns The blue-noise texture.
 * @internal
 */
export function _CreateMeshBlendBlueNoiseTexture(engine: AbstractEngine): RawTexture {
    return _CreateBlueNoiseTexture(engine, _MeshBlendTextureSize, 2, "MeshBlendStableBlueNoise");
}
