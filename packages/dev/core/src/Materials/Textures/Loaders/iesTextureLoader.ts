import { type InternalTexture } from "../internalTexture";
import { type IInternalTextureLoader } from "./internalTextureLoader";
import { Constants } from "../../../Engines/constants";
import { type IIESTextureData, _LoadIESDataAtSize } from "core/Lights/IES/iesLoader";
import { Logger } from "core/Misc/logger";
import { ToHalfFloat } from "core/Misc/halfFloat";
import { Clamp } from "core/Maths/math.scalar.functions";

/**
 * The number of columns of the profile texture, with the first and last at the poles: a multiple of 4, so that each row of
 * bytes or half floats is a multiple of 4 bytes, the row alignment WebGL reads by default. The shaders read any width.
 */
const ProfileTextureWidth = 184;

/**
 * Implementation of the IES Texture Loader.
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export class _IESTextureLoader implements IInternalTextureLoader {
    /**
     * Defines whether the loader supports cascade loading the different faces.
     */
    public readonly supportCascades = false;

    /**
     * Uploads the cube texture data to the WebGL texture. It has already been bound.
     */
    public loadCubeData(): void {
        // eslint-disable-next-line no-throw-literal
        throw ".ies not supported in Cube.";
    }

    /**
     * Uploads the 2D texture data to the WebGL texture. It has already been bound once in the callback.
     * @param data contains the texture data
     * @param texture defines the BabylonJS internal texture
     * @param callback defines the method to call once ready to upload
     */
    public loadData(
        data: ArrayBufferView,
        texture: InternalTexture,
        callback: (width: number, height: number, loadMipmap: boolean, isCompressed: boolean, done: () => void, loadFailed?: boolean) => void
    ): void {
        const uint8array = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

        let textureData: IIESTextureData;
        try {
            textureData = _LoadIESDataAtSize(uint8array, ProfileTextureWidth);
        } catch (error) {
            Logger.Error("Failed to load IES profile: " + (error as Error).message);
            callback(0, 0, false, false, () => {}, true);
            return;
        }

        callback(textureData.width, textureData.height, !!texture.useMipMaps, false, () => {
            const engine = texture.getEngine();
            // An engine that needs power-of-2 textures has already resized the texture: build the profile at that size, as the
            // shaders read it at any size.
            if (texture.width !== textureData.width || texture.height !== textureData.height) {
                textureData = _LoadIESDataAtSize(uint8array, texture.width, texture.height);
            }

            // Half floats can be filtered linearly on WebGL2 and WebGPU, which 32-bit floats can't without the
            // float32-filterable feature (WebGPU) or OES_texture_float_linear (WebGL), while the sampler of the texture filters
            // linearly. The profile is normalized, so half floats keep its precision. WebGL1 has no single-channel red format:
            // it reads luminance, as half floats where it can filter them, and as bytes otherwise.
            const webGL1 = !engine.isWebGPU && engine.version < 2;
            const halfFloat = !webGL1 || engine.getCaps().textureHalfFloatLinearFiltering;
            const values = textureData.data;
            const pixels = halfFloat ? new Uint16Array(values.length) : new Uint8Array(values.length);
            for (let index = 0; index < values.length; index++) {
                pixels[index] = halfFloat ? ToHalfFloat(values[index]) : Math.round(Clamp(values[index], 0, 1) * 255);
            }

            texture.type = halfFloat ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE;
            // WebGL1 samples the profile at the level of detail its derivatives give, so anisotropic filtering applies, and at a
            // pole it spreads the lookup over several texels and, through the wrap, into the other pole. WebGL2 and WebGPU sample
            // it at an explicit level of detail, which anisotropic filtering doesn't apply to.
            texture._disableAnisotropicFiltering = true;
            texture.format = webGL1 ? Constants.TEXTUREFORMAT_LUMINANCE : Constants.TEXTUREFORMAT_R;
            texture._gammaSpace = false;
            // Upload the profile at the texture's size: the default rounds each dimension to a power of 2, which would read the
            // data with the wrong stride. The rows are the horizontal angles from 0 at v = 0, so the upload doesn't flip them,
            // but the texture keeps the invertY it was created with, which the texture cache matches it by.
            const invertY = texture.invertY;
            texture.invertY = false;
            try {
                engine._uploadDataToTextureDirectly(texture, pixels, 0, 0, undefined, true);
            } finally {
                texture.invertY = invertY;
            }
        });
    }
}
