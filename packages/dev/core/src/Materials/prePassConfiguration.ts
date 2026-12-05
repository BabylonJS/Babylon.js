import { type Matrix } from "../Maths/math.vector";
import { type Mesh } from "../Meshes/mesh";
import { type Scene } from "../scene";
import { type Effect } from "../Materials/effect";
import { Constants } from "../Engines/constants";
import { ShaderLanguage } from "./shaderLanguage";
import { type Nullable } from "../types";
import { GetEyeIndex } from "../Cameras/cameraEyes.functions";

/**
 * Configuration needed for prepass-capable materials
 */
export class PrePassConfiguration {
    /**
     * Previous world matrices of meshes carrying this material
     * Used for computing velocity
     */
    public previousWorldMatrices: { [index: number]: Matrix } = {};
    /**
     * Previous view project matrix
     * Used for computing velocity
     */
    public previousViewProjection: Matrix;
    /**
     * Current view projection matrix
     * Used for computing velocity
     */
    public currentViewProjection: Matrix;
    /**
     * Previous bones of meshes carrying this material
     * Used for computing velocity
     */
    public previousBones: { [index: number]: Float32Array } = {};

    private _lastUpdateFrameId: number;

    // The velocity histories of the eyes of a rig after the first (the first eye's, and a single view's, is this configuration), created the
    // first time an eye renders: each eye reads and writes its own previous matrices (see GetEyeIndex)
    private _eyeConfigurations: Nullable<PrePassConfiguration[]> = null;

    /**
     * @internal
     * Gets the configuration holding the velocity history of the view being rendered: this configuration for a single view and for the first
     * eye of a rig, a configuration of its own for each other eye, so that no eye reads the matrices of another eye as its previous ones
     * @param scene defines the scene being rendered
     * @returns the configuration holding the history of the view
     */
    public _getEyeConfiguration(scene: Scene): PrePassConfiguration {
        const eye = GetEyeIndex(scene.activeCamera);
        if (eye === 0) {
            return this;
        }
        const eyes = (this._eyeConfigurations ??= []);
        return (eyes[eye - 1] ??= new PrePassConfiguration());
    }

    /**
     * Add the required uniforms to the current list.
     * @param uniforms defines the current uniform list.
     */
    public static AddUniforms(uniforms: string[]): void {
        uniforms.push("previousWorld", "previousViewProjection", "mPreviousBones");
    }

    /**
     * Add the required samplers to the current list.
     * @param samplers defines the current sampler list.
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public static AddSamplers(samplers: string[]): void {
        // pass
    }

    /**
     * Binds the material data.
     * @param effect defines the effect to update
     * @param scene defines the scene the material belongs to.
     * @param mesh The mesh
     * @param world World matrix of this mesh
     * @param isFrozen Is the material frozen
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public bindForSubMesh(effect: Effect, scene: Scene, mesh: Mesh, world: Matrix, isFrozen: boolean): void {
        if (scene.prePassRenderer && scene.prePassRenderer.enabled && scene.prePassRenderer.currentRTisSceneRT) {
            if (
                scene.prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE) !== -1 ||
                scene.prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) !== -1
            ) {
                // the velocity history of the view being rendered (each eye of a rig has its own)
                const history = this._getEyeConfiguration(scene);
                if (!history.previousWorldMatrices[mesh.uniqueId]) {
                    history.previousWorldMatrices[mesh.uniqueId] = world.clone();
                }

                // WGSL shaders read the camera's previous view-projection from the scene uniform buffer (Scene.finalizeSceneUbo)
                if (effect.shaderLanguage !== ShaderLanguage.WGSL) {
                    if (!history.previousViewProjection) {
                        history.previousViewProjection = scene.getTransformMatrix().clone();
                        history.currentViewProjection = scene.getTransformMatrix().clone();
                    }

                    const engine = scene.getEngine();

                    if (history.currentViewProjection.updateFlag !== scene.getTransformMatrix().updateFlag) {
                        // First update of the prepass configuration for this rendering pass
                        history._lastUpdateFrameId = engine.frameId;
                        history.previousViewProjection.copyFrom(history.currentViewProjection);
                        history.currentViewProjection.copyFrom(scene.getTransformMatrix());
                    } else if (history._lastUpdateFrameId !== engine.frameId) {
                        // The scene transformation did not change from the previous frame (so no camera motion), we must update previousViewProjection accordingly
                        history._lastUpdateFrameId = engine.frameId;
                        history.previousViewProjection.copyFrom(history.currentViewProjection);
                    }

                    effect.setMatrix("previousViewProjection", history.previousViewProjection);
                }

                effect.setMatrix("previousWorld", history.previousWorldMatrices[mesh.uniqueId]);

                // kept in place for the next frame of the view (no allocation)
                history.previousWorldMatrices[mesh.uniqueId].copyFrom(world);
            }
        }
    }
}
