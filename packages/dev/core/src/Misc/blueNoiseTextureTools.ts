import { Constants } from "../Engines/constants";
import { Texture } from "../Materials/Textures/texture.pure";
import { _CreateBlueNoiseTexture } from "../PostProcesses/meshBlendingBlueNoise";
import { type Scene } from "../scene.pure";
import { type Nullable } from "../types";
import { Logger } from "./logger";
import { Observable } from "./observable.pure";
import { Tools } from "./tools.pure";

// The width and height of the blue noise texture: the shaders that sample it repeat it every 256 pixels.
const BlueNoiseTextureSize = 256;

/**
 * The blue noise texture of each scene, by scene id: blue_noise_rgb.png from the asset host, or the blue noise generated in
 * its place after it failed to load.
 * @internal
 */
export const _SceneBlueNoiseTextures: { [sceneId: number]: Texture } = {};

/**
 * Notified with the scene when its blue noise texture becomes ready: once blue_noise_rgb.png loads, or once generated blue
 * noise replaces it. Features that don't check its readiness every frame can wait for it with this.
 * @internal
 */
export const _OnSceneBlueNoiseTextureReadyObservable = /*#__PURE__*/ new Observable<Scene>();

/**
 * Gets the blue noise texture of a scene, which the features that sample it share (OpenPBR materials, IBL shadows), and
 * creates it the first time one of them needs it, so that scenes that don't sample it never request it. The texture belongs
 * to the scene, so the scene's offline provider and delayed texture loading apply to it, and the scene disposes it.
 *
 * If it fails to load, for example offline or when a content security policy blocks the asset host, blue noise generated
 * locally replaces it, with the same size and channels, so that the features that sample it still become ready.
 * @param scene the scene
 * @returns the blue noise texture, or null once the scene is disposed
 * @internal
 */
export function _GetSceneBlueNoiseTexture(scene: Scene): Nullable<Texture> {
    const sceneId = scene.uniqueId;
    const noise = _SceneBlueNoiseTextures[sceneId];
    if (noise || scene.isDisposed) {
        return noise ?? null;
    }
    let texture: Nullable<Texture> = null;
    const useGeneratedNoise = (message?: string) => {
        // A failure reported while the texture is constructed is handled once it is, and one reported after the scene was
        // disposed needs nothing.
        if (!texture || _SceneBlueNoiseTextures[sceneId] !== texture) {
            return;
        }
        Logger.Warn(`Failed to load the blue noise texture (${message ?? "unknown error"}). Using generated blue noise instead.`);
        // The texture that failed is kept until the scene is disposed: the engine can still be loading its fallback image into it.
        _SceneBlueNoiseTextures[sceneId] = _CreateBlueNoiseTexture(scene.getEngine(), BlueNoiseTextureSize, 3, "GeneratedBlueNoise");
        _OnSceneBlueNoiseTextureReadyObservable.notifyObservers(scene);
    };
    texture = new Texture(
        Tools.GetAssetUrl("https://assets.babylonjs.com/core/blue_noise/blue_noise_rgb.png"),
        scene,
        false,
        true,
        Constants.TEXTURE_NEAREST_SAMPLINGMODE,
        () => {
            if (_SceneBlueNoiseTextures[sceneId] === texture) {
                _OnSceneBlueNoiseTextureReadyObservable.notifyObservers(scene);
            }
        },
        useGeneratedNoise
    );
    _SceneBlueNoiseTextures[sceneId] = texture;
    const requested = texture;
    scene.onDisposeObservable.addOnce(() => {
        // The generated texture belongs to the engine, so the scene doesn't dispose it by itself.
        const current = _SceneBlueNoiseTextures[sceneId];
        current?.dispose();
        if (current !== requested) {
            requested.dispose();
        }
        delete _SceneBlueNoiseTextures[sceneId];
    });
    if (texture.loadingError) {
        useGeneratedNoise(texture.errorObject?.message);
    }
    return _SceneBlueNoiseTextures[sceneId];
}
