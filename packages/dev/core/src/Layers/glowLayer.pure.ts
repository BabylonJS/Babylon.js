/** This file must only contain pure code and pure imports */

import { serialize } from "../Misc/decorators";
import { Scene } from "../scene.pure";
import { type Camera } from "../Cameras/camera.pure";
import { Matrix } from "../Maths/math.vector.pure";
import { type SubMesh } from "../Meshes/subMesh.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh.pure";
import { type Mesh } from "../Meshes/mesh.pure";
import { Texture } from "../Materials/Textures/texture.pure";
import { RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { type Effect } from "../Materials/effect.pure";
import { type Material } from "../Materials/material.pure";
import { type PostProcess } from "../PostProcesses/postProcess.pure";
import { BlurPostProcess } from "../PostProcesses/blurPostProcess.pure";
import { ThinGlowLayer, type IThinGlowLayerOptions } from "./thinGlowLayer";

import { EffectLayer } from "./effectLayer";
import { Constants } from "../Engines/constants";
import { type Color4 } from "core/Maths/math.color.pure";
import { SerializationHelper } from "../Misc/decorators.serialization";
import { GetExponentOfTwo } from "../Misc/tools.functions";
import { type ThinBlurPostProcess } from "core/PostProcesses/thinBlurPostProcess";
import { type Nullable } from "../types";
import { type Observer } from "../Misc/observable.pure";
import { type ObjectRenderer } from "../Rendering/objectRenderer";
import { RegisterClass } from "../Misc/typeStore";

/**
 * Glow layer options. This helps customizing the behaviour
 * of the glow layer.
 */
export interface IGlowLayerOptions extends IThinGlowLayerOptions {
    /**
     * Enable MSAA by choosing the number of samples. Default: 1
     */
    mainTextureSamples?: number;

    /**
     * Whether or not to generate a stencil buffer. Default: false
     */
    generateStencilBuffer?: boolean;
}

/**
 * The glow layer Helps adding a glow effect around the emissive parts of a mesh.
 *
 * Once instantiated in a scene, by default, all the emissive meshes will glow.
 *
 * Documentation: https://doc.babylonjs.com/features/featuresDeepDive/mesh/glowLayer
 */
export class GlowLayer extends EffectLayer {
    /**
     * Effect Name of the layer.
     */
    public static get EffectName() {
        return ThinGlowLayer.EffectName;
    }

    /**
     * The default blur kernel size used for the glow.
     */
    public static DefaultBlurKernelSize = 32;

    /**
     * The default texture size ratio used for the glow.
     */
    public static DefaultTextureRatio = 0.5;

    /**
     * Sets the kernel size of the blur.
     */
    public set blurKernelSize(value: number) {
        this._thinEffectLayer.blurKernelSize = value;
    }

    /**
     * Gets the kernel size of the blur.
     */
    @serialize()
    public get blurKernelSize(): number {
        return this._thinEffectLayer.blurKernelSize;
    }

    /**
     * Sets the glow intensity.
     */
    public set intensity(value: number) {
        this._thinEffectLayer.intensity = value;
    }

    /**
     * Gets the glow intensity.
     */
    @serialize()
    public get intensity(): number {
        return this._thinEffectLayer.intensity;
    }

    @serialize("options")
    protected _options: IGlowLayerOptions;

    declare protected readonly _thinEffectLayer: ThinGlowLayer;
    private _horizontalBlurPostprocess1: BlurPostProcess;
    private _verticalBlurPostprocess1: BlurPostProcess;
    private _horizontalBlurPostprocess2: BlurPostProcess;
    private _verticalBlurPostprocess2: BlurPostProcess;
    private _blurTexture1: RenderTargetTexture;
    private _blurTexture2: RenderTargetTexture;
    private _blurTexture1R: Nullable<RenderTargetTexture> = null;
    private _blurTexture2R: Nullable<RenderTargetTexture> = null;
    private _blurTextureWidth = 0;
    private _blurTextureHeight = 0;
    private _blurTextureWidth2 = 0;
    private _blurTextureHeight2 = 0;
    private _blurTextureType = Constants.TEXTURETYPE_UNSIGNED_BYTE;
    private _currentMultiviewEye = -1;
    private _lastCapturedCamera: Nullable<Camera> = null;
    private _lastCapturedMultiview = false;
    private _multiviewEyeViews: [Matrix, Matrix] = [new Matrix(), new Matrix()];
    private _multiviewEyeProjections: [Matrix, Matrix] = [new Matrix(), new Matrix()];
    private _multiviewInitObserver: Nullable<Observer<ObjectRenderer>> = null;
    private _postProcesses1: PostProcess[];
    private _postProcesses2: PostProcess[];
    /**
     * Callback used to let the user override the color selection on a per mesh basis
     */
    public get customEmissiveColorSelector(): (mesh: Mesh, subMesh: SubMesh, material: Material, result: Color4) => void {
        return this._thinEffectLayer.customEmissiveColorSelector;
    }

    public set customEmissiveColorSelector(value: (mesh: Mesh, subMesh: SubMesh, material: Material, result: Color4) => void) {
        this._thinEffectLayer.customEmissiveColorSelector = value;
    }

    /**
     * Callback used to let the user override the texture selection on a per mesh basis
     */
    public get customEmissiveTextureSelector(): (mesh: Mesh, subMesh: SubMesh, material: Material) => Texture {
        return this._thinEffectLayer.customEmissiveTextureSelector;
    }

    public set customEmissiveTextureSelector(value: (mesh: Mesh, subMesh: SubMesh, material: Material) => Texture) {
        this._thinEffectLayer.customEmissiveTextureSelector = value;
    }

    /**
     * Instantiates a new glow Layer and references it to the scene.
     * @param name The name of the layer
     * @param scene The scene to use the layer in
     * @param options Sets of none mandatory options to use with the layer (see IGlowLayerOptions for more information)
     */
    constructor(name: string, scene?: Scene, options?: Partial<IGlowLayerOptions>) {
        super(name, scene, false, new ThinGlowLayer(name, scene, options));

        // Adapt options
        this._options = {
            mainTextureRatio: GlowLayer.DefaultTextureRatio,
            blurKernelSize: 32,
            mainTextureFixedSize: undefined,
            camera: null,
            mainTextureSamples: 1,
            renderingGroupId: -1,
            ldrMerge: false,
            alphaBlendingMode: Constants.ALPHA_ADD,
            mainTextureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            generateStencilBuffer: false,
            excludeByDefault: false,
            ...options,
        };

        // Initialize the layer
        this._init(this._options);
    }

    /**
     * Get the effect name of the layer.
     * @returns The effect name
     */
    public getEffectName(): string {
        return GlowLayer.EffectName;
    }

    /**
     * @internal
     * Create the merge effect. This is the shader use to blit the information back
     * to the main canvas at the end of the scene rendering.
     */
    protected _createMergeEffect(): Effect {
        return this._thinEffectLayer._createMergeEffect();
    }

    /**
     * Creates the render target textures and post processes used in the glow layer.
     */
    protected _createTextureAndPostProcesses(): void {
        this._thinEffectLayer._renderPassId = this._mainTexture.renderPassId;

        let blurTextureWidth = this._mainTextureDesiredSize.width;
        let blurTextureHeight = this._mainTextureDesiredSize.height;
        blurTextureWidth = this._engine.needPOTTextures ? GetExponentOfTwo(blurTextureWidth, this._maxSize) : blurTextureWidth;
        blurTextureHeight = this._engine.needPOTTextures ? GetExponentOfTwo(blurTextureHeight, this._maxSize) : blurTextureHeight;

        let textureType: number;
        if (this._engine.getCaps().textureHalfFloatRender) {
            textureType = Constants.TEXTURETYPE_HALF_FLOAT;
        } else {
            textureType = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        }

        this._blurTexture1 = new RenderTargetTexture(
            "GlowLayerBlurRTT",
            {
                width: blurTextureWidth,
                height: blurTextureHeight,
            },
            this._scene,
            { type: textureType, generateDepthBuffer: false }
        );
        this._blurTexture1.wrapU = Texture.CLAMP_ADDRESSMODE;
        this._blurTexture1.wrapV = Texture.CLAMP_ADDRESSMODE;
        this._blurTexture1.updateSamplingMode(Texture.BILINEAR_SAMPLINGMODE);
        this._blurTexture1.renderParticles = false;
        this._blurTexture1.ignoreCameraViewport = true;

        const blurTextureWidth2 = Math.floor(blurTextureWidth / 2);
        const blurTextureHeight2 = Math.floor(blurTextureHeight / 2);

        this._blurTexture2 = new RenderTargetTexture(
            "GlowLayerBlurRTT2",
            {
                width: blurTextureWidth2,
                height: blurTextureHeight2,
            },
            this._scene,
            { type: textureType, generateDepthBuffer: false }
        );
        this._blurTexture2.wrapU = Texture.CLAMP_ADDRESSMODE;
        this._blurTexture2.wrapV = Texture.CLAMP_ADDRESSMODE;
        this._blurTexture2.updateSamplingMode(Texture.BILINEAR_SAMPLINGMODE);
        this._blurTexture2.renderParticles = false;
        this._blurTexture2.ignoreCameraViewport = true;

        this._blurTextureWidth = blurTextureWidth;
        this._blurTextureHeight = blurTextureHeight;
        this._blurTextureWidth2 = blurTextureWidth2;
        this._blurTextureHeight2 = blurTextureHeight2;
        this._blurTextureType = textureType;
        this._blurTexture1R = null;
        this._blurTexture2R = null;
        this._lastCapturedCamera = null;
        this._lastCapturedMultiview = false;
        this._thinEffectLayer._multiviewTexturesAvailable = false;

        this._textures = [this._blurTexture1, this._blurTexture2];

        this._thinEffectLayer.bindTexturesForCompose = (effect: Effect) => {
            effect.setTexture("textureSampler", this._blurTexture1);
            effect.setTexture("textureSampler2", this._blurTexture2);
            if (this._blurTexture1R && this._blurTexture2R && effect.defines.indexOf("#define MULTIVIEW") >= 0) {
                effect.setTexture("textureSamplerR", this._blurTexture1R);
                effect.setTexture("textureSampler2R", this._blurTexture2R);
            }
            effect.setFloat("offset", this.intensity);
        };

        this._thinEffectLayer._createTextureAndPostProcesses();

        const thinBlurPostProcesses1 = this._thinEffectLayer._postProcesses[0] as ThinBlurPostProcess;
        this._horizontalBlurPostprocess1 = new BlurPostProcess("GlowLayerHBP1", thinBlurPostProcesses1.direction, thinBlurPostProcesses1.kernel, {
            samplingMode: Texture.BILINEAR_SAMPLINGMODE,
            engine: this._scene.getEngine(),
            width: blurTextureWidth,
            height: blurTextureHeight,
            textureType,
            effectWrapper: thinBlurPostProcesses1,
        });
        this._horizontalBlurPostprocess1.width = blurTextureWidth;
        this._horizontalBlurPostprocess1.height = blurTextureHeight;
        this._horizontalBlurPostprocess1.externalTextureSamplerBinding = true;
        this._horizontalBlurPostprocess1.onApplyObservable.add((effect) => {
            effect.setTexture("textureSampler", this._mainTexture);
        });

        const thinBlurPostProcesses2 = this._thinEffectLayer._postProcesses[1] as ThinBlurPostProcess;
        this._verticalBlurPostprocess1 = new BlurPostProcess("GlowLayerVBP1", thinBlurPostProcesses2.direction, thinBlurPostProcesses2.kernel, {
            samplingMode: Texture.BILINEAR_SAMPLINGMODE,
            engine: this._scene.getEngine(),
            width: blurTextureWidth,
            height: blurTextureHeight,
            textureType,
            effectWrapper: thinBlurPostProcesses2,
        });

        const thinBlurPostProcesses3 = this._thinEffectLayer._postProcesses[2] as ThinBlurPostProcess;
        this._horizontalBlurPostprocess2 = new BlurPostProcess("GlowLayerHBP2", thinBlurPostProcesses3.direction, thinBlurPostProcesses3.kernel, {
            samplingMode: Texture.BILINEAR_SAMPLINGMODE,
            engine: this._scene.getEngine(),
            width: blurTextureWidth2,
            height: blurTextureHeight2,
            textureType,
            effectWrapper: thinBlurPostProcesses3,
        });
        this._horizontalBlurPostprocess2.width = blurTextureWidth2;
        this._horizontalBlurPostprocess2.height = blurTextureHeight2;
        this._horizontalBlurPostprocess2.externalTextureSamplerBinding = true;
        this._horizontalBlurPostprocess2.onApplyObservable.add((effect) => {
            effect.setTexture("textureSampler", this._currentMultiviewEye === 1 && this._blurTexture1R ? this._blurTexture1R : this._blurTexture1);
        });

        const thinBlurPostProcesses4 = this._thinEffectLayer._postProcesses[3] as ThinBlurPostProcess;
        this._verticalBlurPostprocess2 = new BlurPostProcess("GlowLayerVBP2", thinBlurPostProcesses4.direction, thinBlurPostProcesses4.kernel, {
            samplingMode: Texture.BILINEAR_SAMPLINGMODE,
            engine: this._scene.getEngine(),
            width: blurTextureWidth2,
            height: blurTextureHeight2,
            textureType,
            effectWrapper: thinBlurPostProcesses4,
        });

        this._postProcesses = [this._horizontalBlurPostprocess1, this._verticalBlurPostprocess1, this._horizontalBlurPostprocess2, this._verticalBlurPostprocess2];
        this._postProcesses1 = [this._horizontalBlurPostprocess1, this._verticalBlurPostprocess1];
        this._postProcesses2 = [this._horizontalBlurPostprocess2, this._verticalBlurPostprocess2];

        this._mainTexture.samples = this._options.mainTextureSamples!;
        this._mainTexture.onAfterUnbindObservable.add(() => {
            const blurTexture1 = this._currentMultiviewEye === 1 && this._blurTexture1R ? this._blurTexture1R : this._blurTexture1;
            const blurTexture2 = this._currentMultiviewEye === 1 && this._blurTexture2R ? this._blurTexture2R : this._blurTexture2;
            const internalTexture = blurTexture1.renderTarget;
            if (internalTexture) {
                this._scene.postProcessManager.directRender(this._postProcesses1, internalTexture, true);

                const internalTexture2 = blurTexture2.renderTarget;
                if (internalTexture2) {
                    this._scene.postProcessManager.directRender(this._postProcesses2, internalTexture2, true);
                }
                this._engine.unBindFramebuffer(internalTexture2 ?? internalTexture, true);
            }
        });

        // Prevent autoClear.
        this._postProcesses.map((pp) => {
            pp.autoClear = false;
        });

        this._mainTextureCreatedSize.width = this._mainTextureDesiredSize.width;
        this._mainTextureCreatedSize.height = this._mainTextureDesiredSize.height;
    }

    /** @internal */
    public override _supportsMultiview(): boolean {
        return true;
    }

    /** @internal */
    public override _needsCaptureForCamera(camera: Camera, isMultiview: boolean): boolean {
        return this._lastCapturedCamera !== camera || this._lastCapturedMultiview !== isMultiview || (isMultiview && !this._thinEffectLayer._multiviewTexturesAvailable);
    }

    /** @internal */
    public override _beforeMonoCapture(camera: Camera): void {
        this._lastCapturedCamera = camera;
        this._lastCapturedMultiview = false;
        this._thinEffectLayer._multiviewTexturesAvailable = false;
    }

    /**
     * @internal
     * Renders both stereo views of a multiview camera into per-eye blurred glow textures so each eye composites its own parallax-accurate glow.
     */
    public override _renderMultiviewMainTexture(camera: Camera): void {
        if (!this._blurTexture1R || !this._blurTexture2R) {
            this._blurTexture1R = new RenderTargetTexture(
                "GlowLayerBlurRTT_R",
                {
                    width: this._blurTextureWidth,
                    height: this._blurTextureHeight,
                },
                this._scene,
                { type: this._blurTextureType, generateDepthBuffer: false }
            );
            this._blurTexture1R.wrapU = Texture.CLAMP_ADDRESSMODE;
            this._blurTexture1R.wrapV = Texture.CLAMP_ADDRESSMODE;
            this._blurTexture1R.updateSamplingMode(Texture.BILINEAR_SAMPLINGMODE);
            this._blurTexture1R.renderParticles = false;
            this._blurTexture1R.ignoreCameraViewport = true;

            this._blurTexture2R = new RenderTargetTexture(
                "GlowLayerBlurRTT2_R",
                {
                    width: this._blurTextureWidth2,
                    height: this._blurTextureHeight2,
                },
                this._scene,
                { type: this._blurTextureType, generateDepthBuffer: false }
            );
            this._blurTexture2R.wrapU = Texture.CLAMP_ADDRESSMODE;
            this._blurTexture2R.wrapV = Texture.CLAMP_ADDRESSMODE;
            this._blurTexture2R.updateSamplingMode(Texture.BILINEAR_SAMPLINGMODE);
            this._blurTexture2R.renderParticles = false;
            this._blurTexture2R.ignoreCameraViewport = true;

            this._textures.push(this._blurTexture1R, this._blurTexture2R);
        }

        // Capture the scene pass's per-eye view and projection matrices against the multiview output
        // target's dimensions (even if an earlier RTT or another GlowLayer already rebound the default
        // framebuffer) BEFORE eye 0's unbind switches away from the multiview target.
        const targetWrapper = camera.outputRenderTarget?.renderTarget ?? null;
        const previousRenderTarget = this._engine._currentRenderTarget;
        if (targetWrapper && previousRenderTarget !== targetWrapper) {
            this._engine._currentRenderTarget = targetWrapper;
        }
        try {
            for (let eye = 0; eye < 2; eye++) {
                const eyeCamera = camera._rigCameras[eye];
                this._multiviewEyeViews[eye].copyFrom(eyeCamera.getViewMatrix());
                this._multiviewEyeProjections[eye].copyFrom(eyeCamera.getProjectionMatrix());
            }
        } finally {
            this._engine._currentRenderTarget = previousRenderTarget;
        }

        const previousActiveCamera = this._mainTexture.activeCamera;
        const previousCameraForLOD = this._mainTexture.cameraForLOD;
        const objectRenderer = this._thinEffectLayer.objectRenderer;
        const previousDontSetTransformationMatrix = objectRenderer.dontSetTransformationMatrix;
        if (!this._multiviewInitObserver) {
            this._multiviewInitObserver = objectRenderer.onInitRenderingObservable.add(() => {
                if (this._currentMultiviewEye >= 0) {
                    this._scene.setTransformMatrix(this._multiviewEyeViews[this._currentMultiviewEye], this._multiviewEyeProjections[this._currentMultiviewEye]);
                }
            });
        }
        this._thinEffectLayer._multiviewTexturesAvailable = false;
        try {
            objectRenderer.dontSetTransformationMatrix = true;
            if (!previousCameraForLOD) {
                this._mainTexture.cameraForLOD = camera;
            }
            for (let eye = 0; eye < 2; eye++) {
                this._currentMultiviewEye = eye;
                this._mainTexture.activeCamera = camera._rigCameras[eye];
                this._scene.incrementRenderId();
                this._mainTexture.render(false, false);
            }
            this._lastCapturedCamera = camera;
            this._lastCapturedMultiview = true;
            this._thinEffectLayer._multiviewTexturesAvailable = true;
        } finally {
            objectRenderer.dontSetTransformationMatrix = previousDontSetTransformationMatrix;
            this._currentMultiviewEye = -1;
            this._mainTexture.cameraForLOD = previousCameraForLOD;
            this._mainTexture.activeCamera = previousActiveCamera;
            if (camera._renderingMultiview) {
                this._scene.setTransformMatrix(this._multiviewEyeViews[0], this._multiviewEyeProjections[0], this._multiviewEyeViews[1], this._multiviewEyeProjections[1]);
            } else {
                this._scene.updateTransformMatrix();
            }
        }
    }

    /**
     * Disposes the glow layer and releases cached camera references.
     */
    public override dispose(): void {
        if (this._multiviewInitObserver) {
            this._thinEffectLayer.objectRenderer.onInitRenderingObservable.remove(this._multiviewInitObserver);
            this._multiviewInitObserver = null;
        }
        this._currentMultiviewEye = -1;
        this._lastCapturedCamera = null;
        this._lastCapturedMultiview = false;
        super.dispose();
    }

    /**
     * Checks for the readiness of the element composing the layer.
     * @param subMesh the mesh to check for
     * @param useInstances specify whether or not to use instances to render the mesh
     * @returns true if ready otherwise, false
     */
    public isReady(subMesh: SubMesh, useInstances: boolean): boolean {
        return this._thinEffectLayer.isReady(subMesh, useInstances);
    }

    /**
     * @returns whether or not the layer needs stencil enabled during the mesh rendering.
     */
    public needStencil(): boolean {
        return false;
    }

    /**
     * Returns true if the mesh can be rendered, otherwise false.
     * @param mesh The mesh to render
     * @param material The material used on the mesh
     * @returns true if it can be rendered otherwise false
     */
    protected override _canRenderMesh(mesh: AbstractMesh, material: Material): boolean {
        return this._thinEffectLayer._canRenderMesh(mesh, material);
    }

    /**
     * Implementation specific of rendering the generating effect on the main canvas.
     * @param effect The effect used to render through
     */
    protected _internalRender(effect: Effect): void {
        this._thinEffectLayer._internalCompose(effect);
    }

    /**
     * Sets the required values for both the emissive texture and and the main color.
     * @param mesh
     * @param subMesh
     * @param material
     */
    protected _setEmissiveTextureAndColor(mesh: Mesh, subMesh: SubMesh, material: Material): void {
        this._thinEffectLayer._setEmissiveTextureAndColor(mesh, subMesh, material);
    }

    /**
     * Returns true if the mesh should render, otherwise false.
     * @param mesh The mesh to render
     * @returns true if it should render otherwise false
     */
    protected override _shouldRenderMesh(mesh: Mesh): boolean {
        return this._thinEffectLayer._shouldRenderMesh(mesh);
    }

    /**
     * Adds specific effects defines.
     * @param defines The defines to add specifics to.
     */
    protected override _addCustomEffectDefines(defines: string[]): void {
        this._thinEffectLayer._addCustomEffectDefines(defines);
    }

    /**
     * Add a mesh in the exclusion list to prevent it to impact or being impacted by the glow layer.
     * This will not have an effect if meshes are excluded by default (see setExcludedByDefault).
     * @param mesh The mesh to exclude from the glow layer
     */
    public addExcludedMesh(mesh: Mesh): void {
        this._thinEffectLayer.addExcludedMesh(mesh);
    }

    /**
     * Remove a mesh from the exclusion list to let it impact or being impacted by the glow layer.
     * This will not have an effect if meshes are excluded by default (see setExcludedByDefault).
     * @param mesh The mesh to remove
     */
    public removeExcludedMesh(mesh: Mesh): void {
        this._thinEffectLayer.removeExcludedMesh(mesh);
    }

    /**
     * Add a mesh in the inclusion list to impact or being impacted by the glow layer.
     * @param mesh The mesh to include in the glow layer
     */
    public addIncludedOnlyMesh(mesh: Mesh): void {
        this._thinEffectLayer.addIncludedOnlyMesh(mesh);
    }

    /**
     * Remove a mesh from the Inclusion list to prevent it to impact or being impacted by the glow layer.
     * @param mesh The mesh to remove
     */
    public removeIncludedOnlyMesh(mesh: Mesh): void {
        this._thinEffectLayer.removeIncludedOnlyMesh(mesh);
    }

    /**
     * Set the excluded by default option.
     * If true, all meshes will be excluded by default unless they are added to the inclusion list.
     * @param value The boolean value to set the excluded by default option to
     */
    public setExcludedByDefault(value: boolean): void {
        this._thinEffectLayer.setExcludedByDefault(value);
    }

    /**
     * Determine if a given mesh will be used in the glow layer
     * @param mesh The mesh to test
     * @returns true if the mesh will be highlighted by the current glow layer
     */
    public override hasMesh(mesh: AbstractMesh): boolean {
        return this._thinEffectLayer.hasMesh(mesh);
    }

    /**
     * Defines whether the current material of the mesh should be use to render the effect.
     * @param mesh defines the current mesh to render
     * @returns true if the material of the mesh should be use to render the effect
     */
    protected override _useMeshMaterial(mesh: AbstractMesh): boolean {
        return this._thinEffectLayer._useMeshMaterial(mesh);
    }

    /**
     * Add a mesh to be rendered through its own material and not with emissive only.
     * @param mesh The mesh for which we need to use its material
     */
    public referenceMeshToUseItsOwnMaterial(mesh: AbstractMesh): void {
        this._thinEffectLayer.referenceMeshToUseItsOwnMaterial(mesh);
    }

    /**
     * Remove a mesh from being rendered through its own material and not with emissive only.
     * @param mesh The mesh for which we need to not use its material
     */
    public unReferenceMeshFromUsingItsOwnMaterial(mesh: AbstractMesh): void {
        this._thinEffectLayer.unReferenceMeshFromUsingItsOwnMaterial(mesh, this._mainTexture.renderPassId);
    }

    /**
     * Free any resources and references associated to a mesh.
     * Internal use
     * @param mesh The mesh to free.
     * @internal
     */
    public _disposeMesh(mesh: Mesh): void {
        this._thinEffectLayer._disposeMesh(mesh);
    }

    /**
     * Gets the class name of the effect layer
     * @returns the string with the class name of the effect layer
     */
    public override getClassName(): string {
        return "GlowLayer";
    }

    /**
     * Serializes this glow layer
     * @returns a serialized glow layer object
     */
    public serialize(): any {
        const serializationObject = SerializationHelper.Serialize(this);
        serializationObject.customType = "BABYLON.GlowLayer";

        let index;

        // Included meshes
        serializationObject.includedMeshes = [];

        const includedOnlyMeshes = this._thinEffectLayer._includedOnlyMeshes;
        if (includedOnlyMeshes.length) {
            for (index = 0; index < includedOnlyMeshes.length; index++) {
                const mesh = this._scene.getMeshByUniqueId(includedOnlyMeshes[index]);
                if (mesh) {
                    serializationObject.includedMeshes.push(mesh.id);
                }
            }
        }

        // Excluded meshes
        serializationObject.excludedMeshes = [];

        const excludedMeshes = this._thinEffectLayer._excludedMeshes;
        if (excludedMeshes.length) {
            for (index = 0; index < excludedMeshes.length; index++) {
                const mesh = this._scene.getMeshByUniqueId(excludedMeshes[index]);
                if (mesh) {
                    serializationObject.excludedMeshes.push(mesh.id);
                }
            }
        }

        return serializationObject;
    }

    /**
     * Creates a Glow Layer from parsed glow layer data
     * @param parsedGlowLayer defines glow layer data
     * @param scene defines the current scene
     * @param rootUrl defines the root URL containing the glow layer information
     * @returns a parsed Glow Layer
     */
    public static override Parse(parsedGlowLayer: any, scene: Scene, rootUrl: string): GlowLayer {
        const gl = SerializationHelper.Parse(() => new GlowLayer(parsedGlowLayer.name, scene, parsedGlowLayer.options), parsedGlowLayer, scene, rootUrl);
        let index;

        // Excluded meshes
        for (index = 0; index < parsedGlowLayer.excludedMeshes.length; index++) {
            const mesh = scene.getMeshById(parsedGlowLayer.excludedMeshes[index]);
            if (mesh) {
                gl.addExcludedMesh(<Mesh>mesh);
            }
        }

        // Included meshes
        for (index = 0; index < parsedGlowLayer.includedMeshes.length; index++) {
            const mesh = scene.getMeshById(parsedGlowLayer.includedMeshes[index]);
            if (mesh) {
                gl.addIncludedOnlyMesh(<Mesh>mesh);
            }
        }

        return gl;
    }
}

let _Registered = false;
/**
 * Register side effects for glowLayer.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterGlowLayer(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    Scene.prototype.getGlowLayerByName = function (name: string): Nullable<GlowLayer> {
        for (let index = 0; index < this.effectLayers?.length; index++) {
            if (this.effectLayers[index].name === name && this.effectLayers[index].getEffectName() === GlowLayer.EffectName) {
                return (<any>this.effectLayers[index]) as GlowLayer;
            }
        }

        return null;
    };

    RegisterClass("BABYLON.GlowLayer", GlowLayer);
}
