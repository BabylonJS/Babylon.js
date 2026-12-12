/** This file must only contain pure code and pure imports */

import { type Vector3 } from "core/Maths/math.vector.pure";
import { serializeAsVector3 } from "core/Misc/decorators";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Texture } from "core/Materials/Textures/texture.pure";
import { Constants } from "core/Engines/constants";
import { Light } from "core/Lights/light";
import { type Effect } from "core/Materials/effect.pure";
import { DecodeLTCTextureDataAsync } from "core/Lights/LTC/ltcTextureTool";
import { type Scene } from "core/scene.pure";
import { Logger } from "core/Misc/logger";

function CreateSceneLTCTextures(scene: Scene): void {
    const useDelayedTextureLoading = scene.useDelayedTextureLoading;
    scene.useDelayedTextureLoading = false;

    const previousState = scene._blockEntityCollection;
    scene._blockEntityCollection = false;

    scene._ltcTextures = {
        LTC1: RawTexture.CreateRGBATexture(null, 64, 64, scene.getEngine(), false, false, Constants.TEXTURE_LINEAR_LINEAR, Constants.TEXTURETYPE_HALF_FLOAT, 0, false, true),
        LTC2: RawTexture.CreateRGBATexture(null, 64, 64, scene.getEngine(), false, false, Constants.TEXTURE_LINEAR_LINEAR, Constants.TEXTURETYPE_HALF_FLOAT, 0, false, true),
    };

    scene._blockEntityCollection = previousState;

    scene._ltcTextures.LTC1.wrapU = Texture.CLAMP_ADDRESSMODE;
    scene._ltcTextures.LTC1.wrapV = Texture.CLAMP_ADDRESSMODE;

    scene._ltcTextures.LTC2.wrapU = Texture.CLAMP_ADDRESSMODE;
    scene._ltcTextures.LTC2.wrapV = Texture.CLAMP_ADDRESSMODE;

    scene.useDelayedTextureLoading = useDelayedTextureLoading;

    // The textures are created on the engine, not the scene, so the scene doesn't dispose them by itself. Dispose them
    // with the scene whether or not their data ever arrives.
    const ltcTextures = scene._ltcTextures;
    scene.onDisposeObservable.addOnce(() => {
        ltcTextures.LTC1.dispose();
        ltcTextures.LTC2.dispose();
    });

    const upload = (ltc1: Uint16Array, ltc2: Uint16Array) => {
        // The scene may have been disposed while the data loaded, and its textures with it.
        if (scene.isDisposed) {
            return;
        }
        try {
            (ltcTextures.LTC1 as RawTexture).update(ltc1);
            (ltcTextures.LTC2 as RawTexture).update(ltc2);
        } catch (error) {
            Logger.Error(`Area Light fail to upload LTC textures data. Error: ${error}`);
        }
    };

    DecodeLTCTextureDataAsync()
        // eslint-disable-next-line github/no-then
        .then(
            (textureData) => upload(textureData[0], textureData[1]),
            (error) => {
                Logger.Error(`Area Light fail to get LTC textures data. Error: ${error}`);

                // Fail open, so materials lit by area lights still become ready: upload a stand-in table whose inverse
                // matrices are the identity and whose Fresnel terms are zero. Area lights then light the diffuse term,
                // which doesn't use the table, and add no specular.
                const texelCount = 64 * 64;
                const ltc1 = new Uint16Array(texelCount * 4);
                for (let texel = 0; texel < texelCount; texel++) {
                    // 0x3c00 is 1 as a half float.
                    ltc1[texel * 4] = 0x3c00;
                    ltc1[texel * 4 + 3] = 0x3c00;
                }
                upload(ltc1, new Uint16Array(texelCount * 4));
            }
        );
}

/**
 * Abstract Area Light class that servers as parent for all Area Lights implementations.
 * The light is emitted from the area in the -Z direction.
 */
export abstract class AreaLight extends Light {
    /**
     * Area Light position.
     */
    @serializeAsVector3()
    public position: Vector3;

    /**
     * Creates a area light object.
     * Documentation : https://doc.babylonjs.com/features/featuresDeepDive/lights/lights_introduction
     * @param name The friendly name of the light
     * @param position The position of the area light.
     * @param scene The scene the light belongs to
     * @param dontAddToScene True to not add the light to the scene
     */
    constructor(name: string, position: Vector3, scene?: Scene, dontAddToScene?: boolean) {
        super(name, scene, dontAddToScene);
        this.position = position;

        if (!this._scene._ltcTextures) {
            CreateSceneLTCTextures(this._scene);
        }
    }

    public override transferTexturesToEffect(effect: Effect, lightIndex: string): Light {
        if (this._scene._ltcTextures) {
            effect.setTexture("areaLightsLTC1Sampler", this._scene._ltcTextures.LTC1);
            effect.setTexture("areaLightsLTC2Sampler", this._scene._ltcTextures.LTC2);
        }
        return this;
    }

    /**
     * Prepares the list of defines specific to the light type.
     * @param defines the list of defines
     * @param lightIndex defines the index of the light for the effect
     */
    public prepareLightSpecificDefines(defines: any, lightIndex: number): void {
        defines["AREALIGHT" + lightIndex] = true;
        defines["AREALIGHTUSED"] = true;
    }

    /**
     * @internal
     */
    public override _getSlotResourceKind(): "area" | "clustered" | null {
        return "area";
    }

    public override _isReady(): boolean {
        if (this._scene._ltcTextures) {
            return this._scene._ltcTextures.LTC1.isReady() && this._scene._ltcTextures.LTC2.isReady();
        }

        return false;
    }
}
