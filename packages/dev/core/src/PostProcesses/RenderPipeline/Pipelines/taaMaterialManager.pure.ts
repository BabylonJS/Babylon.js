/** This file must only contain pure code and pure imports */

import { type Camera } from "core/Cameras/camera.pure";
import { type Material } from "core/Materials/material.pure";
import { MaterialDefines } from "core/Materials/materialDefines";
import { MaterialPluginBase } from "core/Materials/materialPluginBase.pure";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "core/Materials/materialPluginManager.pure";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { type UniformBuffer } from "core/Materials/uniformBuffer";
import { Vector2 } from "core/Maths/math.vector.pure";
import { type Scene } from "core/scene.pure";
import { type DeepImmutable, type Nullable } from "core/types";
import { RegisterClass } from "../../../Misc/typeStore";

class TAAJitterMaterialDefines extends MaterialDefines {
    TAA_JITTER = false;
}

class TAAJitterMaterialPlugin extends MaterialPluginBase {
    public static readonly Name = "TAAJitter";

    private _manager: Nullable<TAAMaterialManager>;
    public get manager(): Nullable<TAAMaterialManager> {
        return this._manager;
    }

    public set manager(manager: Nullable<TAAMaterialManager>) {
        if (this._manager === manager) {
            return;
        }
        this.dispose();
        this._manager = manager;
        manager?._materialPlugins.push(this);
        this._updateMaterial();
    }

    public get isEnabled(): boolean {
        return this._manager?.isEnabled ?? false;
    }

    constructor(material: Material) {
        super(material, TAAJitterMaterialPlugin.Name, 300, new TAAJitterMaterialDefines());
        this.registerForExtraEvents = true;
        this.doNotSerialize = true;
    }

    /** @internal */
    public _updateMaterial(): void {
        this._enable(this.isEnabled);
        this.markAllDefinesAsDirty();
    }

    public override isCompatible(): boolean {
        return true;
    }

    public override getClassName(): string {
        return "TAAJitterMaterialPlugin";
    }

    public override prepareDefines(defines: TAAJitterMaterialDefines): void {
        defines.TAA_JITTER = this.isEnabled;
    }

    public override getUniforms(shaderLanguage = ShaderLanguage.GLSL) {
        if (shaderLanguage === ShaderLanguage.GLSL) {
            return {
                ubo: [{ name: "taa_jitter", size: 2, type: "vec2" }],
                vertex: `
                    #ifdef TAA_JITTER
                    uniform vec2 taa_jitter;
                    #endif
                `,
            };
        } else {
            // WGSL reads the jitter from the scene uniform buffer of the pass (Scene.finalizeSceneUbo)
            return {};
        }
    }

    public override hardBindForSubMesh(uniformBuffer: UniformBuffer): void {
        if (this.isEnabled && this._material.shaderLanguage !== ShaderLanguage.WGSL) {
            const jitter = this._manager!.jitter;
            uniformBuffer.updateFloat2("taa_jitter", jitter.x, jitter.y);
        }
    }

    public override getCustomCode(shaderType: string, shaderLanguage = ShaderLanguage.GLSL) {
        // We jitter instead of modifying the camera so the velocity buffer stays unaffected
        // More info: https://sugulee.wordpress.com/2021/06/21/temporal-anti-aliasingtaa-tutorial/
        if (shaderType !== "vertex") {
            return null;
        } else if (shaderLanguage === ShaderLanguage.WGSL) {
            return {
                CUSTOM_VERTEX_MAIN_END: `
                    #ifdef TAA_JITTER
                    vertexOutputs.position += vec4f(scene.taaJitter * vertexOutputs.position.w, 0.0, 0.0);
                    #endif
                `,
            };
        } else {
            return {
                CUSTOM_VERTEX_MAIN_END: `
                    #ifdef TAA_JITTER
                    gl_Position.xy += taa_jitter * gl_Position.w;
                    #endif
                `,
            };
        }
    }

    public override dispose(): void {
        if (this._manager) {
            const index = this._manager._materialPlugins.indexOf(this);
            if (index !== -1) {
                this._manager._materialPlugins.splice(index, 1);
            }
        }
    }
}

/**
 * Applies and manages the TAA jitter plugin on all materials.
 */
export class TAAMaterialManager {
    private _isEnabled = true;
    /**
     * Set to enable or disable the jitter offset on all materials.
     */
    public get isEnabled(): boolean {
        return this._isEnabled;
    }

    public set isEnabled(enabled: boolean) {
        if (this._isEnabled === enabled) {
            return;
        }
        this._isEnabled = enabled;
        for (const plugin of this._materialPlugins) {
            plugin._updateMaterial();
        }
    }

    /**
     * The current jitter offset to apply to all materials.
     */
    public readonly jitter = new Vector2();

    /**
     * @internal The jitter a TAA post-process computed for each of its cameras, and the frame it computed it in. In WGSL, the views of a camera
     * (each eye of its rig) get that camera's jitter, until the end of the next frame. With none, every camera's view gets the manager's jitter.
     */
    public readonly _cameraJitters = new Map<Camera, { jitter: Vector2; frameId: number }>();

    /**
     * @internal Keeps the manager's jitter as the one a TAA post-process computed for its camera in this frame. The records of cameras that
     * stopped rendering are dropped: they would give no jitter anymore.
     * @param camera the camera the jitter was computed for (the parent of a rig)
     * @param frameId the engine's frame id
     */
    public _setCameraJitter(camera: Camera, frameId: number): void {
        for (const [other, record] of this._cameraJitters) {
            if (record.frameId < frameId - 1) {
                this._cameraJitters.delete(other);
            }
        }
        let record = this._cameraJitters.get(camera);
        if (!record) {
            record = { jitter: new Vector2(), frameId };
            this._cameraJitters.set(camera, record);
        }
        record.jitter.copyFrom(this.jitter);
        record.frameId = frameId;
    }

    /**
     * @internal Gets the jitter of a camera's view (WGSL): the jitter computed for that camera, or for the rig it is an eye of, in this frame or
     * the previous one. A manager used on its own, with no TAA post-process, gives its jitter to every camera's view.
     * @param camera the camera whose view is being rendered
     * @param frameId the engine's frame id
     * @returns the jitter, in clip space
     */
    public _getCameraJitter(camera: Camera, frameId: number): DeepImmutable<Vector2> {
        if (this._cameraJitters.size === 0) {
            return this.jitter;
        }
        let record = this._cameraJitters.get(camera);
        if (!record) {
            // the eyes are found in the rig of the TAA's camera: the frame graph unsets their rigParent while they render
            for (const [taaCamera, taaRecord] of this._cameraJitters) {
                if (taaCamera._rigCameras.includes(camera)) {
                    record = taaRecord;
                    break;
                }
            }
        }
        return record && record.frameId >= frameId - 1 ? record.jitter : Vector2.ZeroReadOnly;
    }

    /** @internal */
    public readonly _materialPlugins: TAAJitterMaterialPlugin[] = [];

    private readonly _scene: Scene;

    // the material plugin factory is global: it stays registered while a manager of any scene is not disposed
    private static _LiveCount = 0;
    private _isDisposed = false;

    /**
     * @param scene All materials in this scene will have a jitter offset applied to them.
     */
    constructor(scene: Scene) {
        this._scene = scene;
        // WGSL materials read the jitter of the scene's manager from its uniform buffer (Scene.finalizeSceneUbo)
        scene._taaMaterialManager = this;
        for (const material of scene.materials) {
            this._getPlugin(material);
        }
        TAAMaterialManager._LiveCount++;
        // a new material gets the manager of its scene
        RegisterMaterialPlugin(TAAJitterMaterialPlugin.Name, (material) => material.getScene()._taaMaterialManager?._getPlugin(material) ?? null);
    }

    /**
     * Disposes of the material manager.
     */
    public dispose(): void {
        if (this._isDisposed) {
            return;
        }
        this._isDisposed = true;
        if (this._scene._taaMaterialManager === this) {
            this._scene._taaMaterialManager = null;
        }
        if (--TAAMaterialManager._LiveCount === 0) {
            UnregisterMaterialPlugin(TAAJitterMaterialPlugin.Name);
        }
        this._cameraJitters.clear();
        const plugins = this._materialPlugins.splice(0, this._materialPlugins.length);
        for (const plugin of plugins) {
            plugin.manager = null;
        }
    }

    /** @internal */
    public _getPlugin(material: Material): Nullable<TAAJitterMaterialPlugin> {
        if (!material.pluginManager) {
            return null;
        }
        let plugin = material.pluginManager.getPlugin<TAAJitterMaterialPlugin>(TAAJitterMaterialPlugin.Name);
        if (!plugin) {
            plugin = new TAAJitterMaterialPlugin(material);
        }
        plugin.manager = this;
        return plugin;
    }
}

let _Registered = false;
/**
 * Register side effects for taaMaterialManager.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterTaaMaterialManager(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    RegisterClass(`BABYLON.TAAJitterMaterialPlugin`, TAAJitterMaterialPlugin);
}
