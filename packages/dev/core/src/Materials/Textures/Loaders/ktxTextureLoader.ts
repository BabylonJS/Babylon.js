import { KhronosTextureContainer } from "../../../Misc/khronosTextureContainer";
import { type IKTX2RawData, KhronosTextureContainer2 } from "../../../Misc/khronosTextureContainer2";
import { type Nullable } from "../../../types";
import { type InternalTexture } from "../../../Materials/Textures/internalTexture";
import { type IInternalTextureLoader } from "./internalTextureLoader";
import { Logger } from "../../../Misc/logger";
import { MapSRGBToLinear } from "../../../Misc/textureFormat.functions";
import { Constants } from "../../../Engines/constants";
import { FromHalfFloat } from "../../../Misc/halfFloat";
import { CubeMapToSphericalPolynomialTools } from "../../../Misc/HighDynamicRange/cubemapToSphericalPolynomial";
import { SphericalPolynomial } from "../../../Maths/sphericalPolynomial.pure";
import { RegisterBaseTexturePolynomial } from "../baseTexture.polynomial.pure";

/**
 * Computes the spherical polynomial of the first level of a cube texture from its texels: for a prefiltered texture, the first
 * level is the unfiltered radiance. Block compressed formats can't be read, so they have none.
 * @param data the levels of the cube texture, with the faces in the order +X, -X, +Y, -Y, +Z, -Z
 * @returns the spherical polynomial, or null if the texels can't be read
 */
function ComputeSphericalPolynomial(data: IKTX2RawData): Nullable<SphericalPolynomial> {
    const format = data.format;
    if (format.compressed || format.format !== Constants.TEXTUREFORMAT_RGBA) {
        return null;
    }
    const faces = data.levels[0].map((image) => (format.type === Constants.TEXTURETYPE_HALF_FLOAT ? Float32Array.from(image as Uint16Array, FromHalfFloat) : image));
    return CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({
        size: data.width,
        right: faces[0],
        left: faces[1],
        up: faces[2],
        down: faces[3],
        front: faces[4],
        back: faces[5],
        format: Constants.TEXTUREFORMAT_RGBA,
        type: format.type === Constants.TEXTURETYPE_UNSIGNED_BYTE ? Constants.TEXTURETYPE_UNSIGNED_BYTE : Constants.TEXTURETYPE_FLOAT,
        gammaSpace: format.srgb,
    });
}

/**
 * Implementation of the KTX Texture Loader.
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export class _KTXTextureLoader implements IInternalTextureLoader {
    /**
     * Defines whether the loader supports cascade loading the different faces.
     */
    public readonly supportCascades = false;

    /**
     * Uploads the cube texture data to the WebGL texture. It has already been bound.
     * @param data contains the texture data
     * @param texture defines the BabylonJS internal texture
     * @param createPolynomials will be true if polynomials have been requested
     * @param onLoad defines the callback to trigger once the texture is ready
     * @param onError defines the callback to trigger in case of error
     */
    public loadCubeData(
        data: ArrayBufferView | ArrayBufferView[],
        texture: InternalTexture,
        createPolynomials: boolean,
        onLoad: Nullable<(data?: any) => void>,
        onError?: Nullable<(message?: string, exception?: any) => void>
    ): void {
        if (Array.isArray(data)) {
            return;
        }

        if (KhronosTextureContainer2.IsValid(data)) {
            this._loadKtx2CubeData(data, texture, createPolynomials, onLoad, onError);
            return;
        }

        // Need to invert vScale as invertY via UNPACK_FLIP_Y_WEBGL is not supported by compressed texture
        texture._invertVScale = !texture.invertY;
        const engine = texture.getEngine();
        const ktx = new KhronosTextureContainer(data, 6);

        const mappedFormat = MapSRGBToLinear(ktx.glInternalFormat);
        if (mappedFormat !== null) {
            texture.format = mappedFormat;
            texture._useSRGBBuffer = engine._getUseSRGBBuffer(true, !texture.generateMipMaps);
            texture._gammaSpace = true;
        } else {
            texture.format = ktx.glInternalFormat;
        }

        const loadMipmap = ktx.numberOfMipmapLevels > 1 && texture.generateMipMaps;

        engine._unpackFlipY(true);

        ktx.uploadLevels(texture, texture.generateMipMaps);

        texture.width = ktx.pixelWidth;
        texture.height = ktx.pixelHeight;

        engine._setCubeMapTextureParams(texture, loadMipmap, ktx.numberOfMipmapLevels - 1);
        texture.isReady = true;
        texture.onLoadedObservable.notifyObservers(texture);
        texture.onLoadedObservable.clear();

        if (onLoad) {
            onLoad();
        }
    }

    private _loadKtx2CubeData(
        data: ArrayBufferView,
        texture: InternalTexture,
        createPolynomials: boolean,
        onLoad: Nullable<(data?: any) => void>,
        onError?: Nullable<(message?: string, exception?: any) => void>
    ): void {
        // the observers of the texture can read its spherical polynomial
        RegisterBaseTexturePolynomial();

        const engine = texture.getEngine();
        const fail = (message: string, exception?: any) => onError?.(`Failed to load KTX2 cube texture data: ${message}`, exception);
        let rawData: Nullable<IKTX2RawData>;
        try {
            rawData = KhronosTextureContainer2._ReadRawData(data, texture, 6);
        } catch (error) {
            fail(error.message, error);
            return;
        }
        if (!rawData) {
            fail("only cube textures with levels stored as-is are supported, not Basis Universal or supercompressed ones.");
            return;
        }
        // without explicit LODs, the engine samples a prefiltered texture through three textures that it only fills from DDS data
        if (texture._isPrefiltered && !engine.getCaps().textureLOD) {
            fail("a prefiltered cube texture needs the textureLOD capability, which the engine does not have.");
            return;
        }

        try {
            KhronosTextureContainer2._UploadRawData(texture, rawData);
            engine._setCubeMapTextureParams(texture, texture.generateMipMaps, rawData.levels.length - 1);
            if (rawData.samplingMode !== null) {
                engine.updateTextureSamplingMode(rawData.samplingMode, texture);
            }
        } catch (error) {
            // the engine disposes the texture
            fail(error.message, error);
            return;
        }

        // the polynomial is settled before the observers of the texture run, as for DDS
        const sphericalPolynomial = createPolynomials ? ComputeSphericalPolynomial(rawData) : null;
        if (sphericalPolynomial) {
            texture._sphericalPolynomial = sphericalPolynomial;
        } else if (!createPolynomials && texture._isPrefiltered) {
            texture._sphericalPolynomial = texture._sphericalPolynomial ?? new SphericalPolynomial();
        } else if (rawData.format.compressed) {
            // the texels of block compressed faces can't be read back to compute it later
            texture._sphericalPolynomialComputed = true;
        }

        texture.isReady = true;
        texture.onLoadedObservable.notifyObservers(texture);
        texture.onLoadedObservable.clear();

        // a prefiltered cube texture takes its texture and spherical polynomial from these
        onLoad?.({ texture, width: rawData.width, info: { sphericalPolynomial } });
    }

    /**
     * Uploads the 2D texture data to the WebGL texture. It has already been bound once in the callback.
     * @param data contains the texture data
     * @param texture defines the BabylonJS internal texture
     * @param callback defines the method to call once ready to upload
     * @param options
     * @param ownsData defines whether nothing else holds data, so its buffer can be transferred
     */
    public loadData(
        data: ArrayBufferView,
        texture: InternalTexture,
        callback: (width: number, height: number, loadMipmap: boolean, isCompressed: boolean, done: () => void, loadFailed: boolean, loadError?: any) => void,
        options?: any,
        ownsData?: boolean
    ): void {
        if (KhronosTextureContainer.IsValid(data)) {
            // Need to invert vScale as invertY via UNPACK_FLIP_Y_WEBGL is not supported by compressed texture
            texture._invertVScale = !texture.invertY;
            const ktx = new KhronosTextureContainer(data, 1);

            const mappedFormat = MapSRGBToLinear(ktx.glInternalFormat);
            if (mappedFormat !== null) {
                texture.format = mappedFormat;
                texture._useSRGBBuffer = texture.getEngine()._getUseSRGBBuffer(true, !texture.generateMipMaps);
                texture._gammaSpace = true;
            } else {
                texture.format = ktx.glInternalFormat;
            }

            callback(
                ktx.pixelWidth,
                ktx.pixelHeight,
                texture.generateMipMaps,
                true,
                () => {
                    ktx.uploadLevels(texture, texture.generateMipMaps);
                },
                ktx.isInvalid
            );
        } else if (KhronosTextureContainer2.IsValid(data)) {
            let rawData: Nullable<IKTX2RawData>;
            try {
                rawData = KhronosTextureContainer2._ReadRawData(data, texture, 1);
            } catch (error) {
                Logger.Warn(`Failed to load KTX2 texture data: ${error.message}`);
                callback(0, 0, false, false, () => {}, true, error);
                return;
            }
            if (rawData) {
                // the levels are uploaded as stored, without the decoder
                const raw = rawData;
                if (options) {
                    // what the decoder reports of the data it decodes, with no transcoder
                    options.transcodedFormat = raw.format.internalFormat;
                    options.isInGammaSpace = raw.format.srgb;
                    options.hasAlpha = raw.format.hasAlpha;
                    options.transcoderName = "none";
                }
                if (raw.samplingMode !== null) {
                    texture.samplingMode = raw.samplingMode;
                }
                callback(raw.width, raw.height, raw.levels.length > 1, true, () => KhronosTextureContainer2._UploadRawData(texture, raw), false);
                return;
            }

            const ktx2 = new KhronosTextureContainer2(texture.getEngine());
            // eslint-disable-next-line github/no-then
            ktx2._uploadAsync(data, texture, options, ownsData).then(
                () => {
                    callback(texture.width, texture.height, texture.generateMipMaps, true, () => {}, false);
                },
                (error) => {
                    Logger.Warn(`Failed to load KTX2 texture data: ${error.message}`);
                    callback(0, 0, false, false, () => {}, true, error);
                }
            );
        } else {
            Logger.Error("texture missing KTX identifier");
            callback(0, 0, false, false, () => {}, true, "texture missing KTX identifier");
        }
    }
}
