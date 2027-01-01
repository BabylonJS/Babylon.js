/** This file must only contain pure code and pure imports */

import { type Matrix } from "../Maths/math.vector.pure";
import { VertexBuffer } from "../Buffers/buffer.pure";
import { type SubMesh } from "../Meshes/subMesh.pure";
import { Constants } from "../Engines/constants";
import { type SmartArray } from "../Misc/smartArray";
import { Texture } from "../Materials/Textures/texture.pure";
import { type InternalTexture } from "../Materials/Textures/internalTexture";
import { type BaseTexture } from "../Materials/Textures/baseTexture.pure";
import { type ThinTexture } from "../Materials/Textures/thinTexture";
import { MultiRenderTarget } from "../Materials/Textures/multiRenderTarget.pure";
import { type PrePassRenderer } from "../Rendering/prePassRenderer.pure";
import { type Scene } from "../scene.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh.pure";
import { type Mesh } from "../Meshes/mesh.pure";
import { Color4 } from "../Maths/math.color.pure";
import { _WarnImport } from "../Misc/devTools";
import { type Observer } from "../Misc/observable.pure";
import { type AbstractEngine } from "../Engines/abstractEngine.pure";
import { type ThinEngine } from "../Engines/thinEngine.pure";
import { type WebGPUEngine } from "../Engines/webgpuEngine.pure";
import { _GetVertexBufferCount } from "../Engines/WebGPU/webgpuVertexBufferLayout.functions";
import { type Nullable } from "../types";
import { Material } from "../Materials/material.pure";
import { MaterialFlags } from "../Materials/materialFlags";
import { BindClipPlane, PrepareStringDefinesForClipPlanes, AddClipPlaneUniforms } from "../Materials/clipPlaneMaterialHelper";
import {
    BindMorphTargetParameters,
    BindSceneUniformBuffer,
    PrepareDefinesAndAttributesForMorphTargets,
    PushAttributesForInstances,
    PrepareDefinesForIBL,
    PrepareUniformsAndSamplersForIBL,
    IsTwoChannelTexture,
} from "../Materials/materialHelper.functions";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { type OpenPBRMaterial } from "../Materials/PBR/openpbrMaterial.pure";
import { type IblShadowsRenderPipeline } from "./IBLShadows/iblShadowsRenderPipeline.pure";
import { RegisterGeometryBufferRendererSceneComponent } from "./geometryBufferRendererSceneComponent.pure";
import { _IsGaussianSplattingMesh } from "../Meshes/GaussianSplatting/gaussianSplatting.functions";
import { GetEyeIndex } from "../Cameras/cameraEyes.functions";
import { _CanBlendWithMeshBlendTag, _IsMeshBlendingSupported } from "../Meshes/meshBlendingTag";
import {
    _GetGeometryRenderingMeshBlendTag,
    _GetGeometryRenderingObjectId,
    type GeometryRenderingMeshBlendTagProvider,
    type GeometryRenderingObjectIdProvider,
} from "../Materials/materialHelper.geometryrendering";

const TempDimensions = { width: 0, height: 0 };

/** @internal */
interface ISavedTransformationMatrix {
    world: Matrix;
    viewProjection: Matrix;
    // The histories of the other eyes of a rig (the first eye's is this one, as for a single view): the geometry buffer renders the view of
    // each eye, and each eye reads and writes its own, with its own view-projection
    eyes?: ISavedTransformationMatrix[];
    // the bones of the mesh in an eye after the first (the first eye's are in _previousBonesTransformationMatrices)
    bones?: Float32Array;
    // true when another eye created this entry before eye 0 rendered the mesh for the first time
    _eye0Uninitialized?: boolean;
}

/**
 * Type, format and sampling settings for a geometry buffer render target.
 */
export interface IGeometryBufferTextureTypeAndFormat {
    /** Texture type for the target. */
    textureType: number;
    /** Texture format for the target. */
    textureFormat: number;
    /** Optional sampling mode for the target texture. Defaults to bilinear when omitted. */
    samplingMode?: number;
}

export const Samplers = [
    "diffuseSampler",
    "bumpSampler",
    "reflectivitySampler",
    "metallicSampler",
    "roughnessSampler",
    "albedoSampler",
    "microSurfaceSampler",
    "morphTargets",
    "boneSampler",
    "bakedVertexAnimationTexture",
    "transmissionWeightSampler",
    "subsurfaceWeightSampler",
    "iblShadowSampler",
];

/** list the uniforms used by the geometry renderer */
export const Uniforms = [
    "world",
    "mBones",
    "viewProjection",
    "diffuseMatrix",
    "alphaCutOff",
    "alphaTestFactor",
    "view",
    "previousWorld",
    "previousViewProjection",
    "mPreviousBones",
    "bumpMatrix",
    "reflectivityMatrix",
    "metallicMatrix",
    "roughnessMatrix",
    "albedoMatrix",
    "microSurfaceMatrix",
    "transmissionWeightMatrix",
    "subsurfaceWeightMatrix",
    "reflectivityColor",
    "albedoColor",
    "reflectionMatrix",
    "vTransmissionWeight",
    "vSubsurfaceWeight",
    "vEyePosition",
    "vTransmissionScatterAnisotropy",
    "vSubsurfaceScatterAnisotropy",
    "shadowTextureSize",
    "metallic",
    "glossiness",
    "autoMicroSurfaceColorFactor",
    "microSurfaceLevel",
    "vTangentSpaceParams",
    "vBumpInfos",
    "morphTargetInfluences",
    "morphTargetCount",
    "morphTargetTextureInfo",
    "morphTargetTextureIndices",
    "boneTextureInfo",
    "bakedVertexAnimationSettings",
    "bakedVertexAnimationTextureSizeInverted",
    "bakedVertexAnimationTime",
    "objectId",
    "meshBlendTag",
];

/**
 * This renderer is helpful to fill one of the render target with a geometry buffer.
 */
export class GeometryBufferRenderer {
    /**
     * Force all the standard materials to compile to glsl even on WebGPU engines.
     * False by default. This is mostly meant for backward compatibility.
     */
    public static ForceGLSL = false;
    /**
     * Constant used to retrieve the depth texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.DEPTH_TEXTURE_INDEX)
     */
    public static readonly DEPTH_TEXTURE_TYPE = 0;
    /**
     * Constant used to retrieve the normal texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.NORMAL_TEXTURE_INDEX)
     */
    public static readonly NORMAL_TEXTURE_TYPE = 1;
    /**
     * Constant used to retrieve the position texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.POSITION_TEXTURE_INDEX)
     */
    public static readonly POSITION_TEXTURE_TYPE = 2;
    /**
     * Constant used to retrieve the velocity texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.VELOCITY_TEXTURE_INDEX)
     */
    public static readonly VELOCITY_TEXTURE_TYPE = 3;
    /**
     * Constant used to retrieve the reflectivity texture index in the G-Buffer textures array
     * using the getIndex(GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE)
     */
    public static readonly REFLECTIVITY_TEXTURE_TYPE = 4;

    /**
     * Constant used to retrieve the screen-space depth texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE)
     */
    public static readonly SCREENSPACE_DEPTH_TEXTURE_TYPE = 5;

    /**
     * Constant used to retrieve the linear velocity texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.VELOCITY_LINEAR_TEXTURE_TYPE)
     */
    public static readonly VELOCITY_LINEAR_TEXTURE_TYPE = 6;

    /**
     * Constant used to retrieve the irradiance texture index in the G-Buffer textures array
     * using getIndex(GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE)
     */
    public static readonly IRRADIANCE_TEXTURE_TYPE = 7;

    /**
     * Constant used to retrieve the object ID texture index in the G-Buffer textures array.
     * Object IDs are stored as 24-bit unsigned integers encoded in the RGB channels.
     */
    public static readonly OBJECT_ID_TEXTURE_TYPE = 8;

    /**
     * Constant used to retrieve the packed mesh-blending tag texture index in the G-Buffer textures array.
     */
    public static readonly MESH_BLEND_TAG_TEXTURE_TYPE = 9;

    // the irradiance texture of each geometry buffer renderer that renders its irradiance itself (see _indexIrradianceTexture)
    private static readonly _IrradianceTexturesWithoutDirectLight = /*#__PURE__*/ new WeakSet<ThinTexture>();

    /**
     * @internal
     * Whether a texture is the irradiance texture a geometry buffer renderer renders now. It holds the environment lighting only, unlike
     * the irradiance of the prepass or the frame graph, so a material sampling it adds the direct lighting itself.
     * @param texture defines the texture
     * @returns true if a geometry buffer renderer renders its irradiance in the texture
     */
    public static _IsIrradianceWithoutDirectLight(texture: ThinTexture): boolean {
        return GeometryBufferRenderer._IrradianceTexturesWithoutDirectLight.has(texture);
    }

    /**
     * Dictionary used to store the previous transformation matrices of each rendered mesh
     * in order to compute objects velocities when enableVelocity is set to "true"
     * @internal
     */
    public _previousTransformationMatrices: { [index: number]: ISavedTransformationMatrix } = {};
    /**
     * Dictionary used to store the previous bones transformation matrices of each rendered mesh
     * in order to compute objects velocities when enableVelocity is set to "true"
     * @internal
     */
    public _previousBonesTransformationMatrices: { [index: number]: Float32Array } = {};
    /**
     * Array used to store the ignored skinned meshes while computing velocity map (typically used by the motion blur post-process).
     * Avoids computing bones velocities and computes only mesh's velocity itself (position, rotation, scaling).
     */
    public excludedSkinnedMeshesFromVelocity: AbstractMesh[] = [];

    private _renderTransparentMeshes = true;

    /** Gets or sets a boolean indicating if transparent meshes should be rendered */
    public get renderTransparentMeshes(): boolean {
        return this._renderTransparentMeshes;
    }

    public set renderTransparentMeshes(value: boolean) {
        if (value && this._enableMeshBlendTag && !_CanBlendWithMeshBlendTag(this._scene.getEngine())) {
            throw new Error("GeometryBufferRenderer: transparent mesh-blending tags require per-target blend parameters");
        }
        this._renderTransparentMeshes = value;
    }

    /**
     * Provides the object ID written for each rendered mesh.
     *
     * IDs must be integers between 0 and 0xFFFFFF. ID 0 is reserved for background or excluded meshes.
     * Instances use the ID of their source mesh. The default is the mesh unique ID.
     * Default IDs are only stable for the lifetime of the current scene and should not be persisted.
     * The provider runs in the render hot path and may be called multiple times for the same mesh in a frame.
     * @see https://playground.babylonjs.com/?version=preview#SQXZ3X#1
     */
    public objectIdProvider?: GeometryRenderingObjectIdProvider;

    /**
     * Provides the packed mesh-blending tag written for each rendered mesh.
     *
     * Tags must be 0 or contain a group ID between 1 and 63 in their low six bits. Tag 0 disables mesh blending.
     * By default, meshes use their `meshBlendingTag` property. Instances and thin instances use the source mesh tag.
     * The provider runs in the render hot path and receives the source mesh for instanced draws.
     * It should avoid allocations and return a consistent value for a mesh during a render.
     */
    public meshBlendTagProvider?: GeometryRenderingMeshBlendTagProvider;

    /**
     * Gets or sets a boolean indicating if normals should be generated in world space (default: false, meaning normals are generated in view space)
     */
    public generateNormalsInWorldSpace = false;

    /**
     * Gets or sets whether the geometry pass reproduces the parallax of StandardMaterial and PBRMaterial (default: true): it displaces the
     * coordinates of the bump, reflectivity, albedo and alpha test textures as the material does, so that the normals, reflectivity and
     * cutouts of the G buffer match the color pass. With parallax occlusion, that runs the material's ray march (up to 15 bump texture
     * fetches per fragment) a second time, in the geometry pass: set it to false to leave the parallax out of the G buffer, as before it
     * was reproduced (its normals then ignore the displacement, and the micro-surface of PBRMaterial's textures is kept alone under parallax).
     */
    public reproduceMaterialParallax = true;

    private _normalsAreUnsigned = false;

    /**
     * Gets a boolean indicating if normals are encoded in the [0,1] range in the render target. If true, you should do `normal = normal_rt * 2.0 - 1.0` to get the right normal
     */
    public get normalsAreUnsigned() {
        return this._normalsAreUnsigned;
    }

    private _scene: Scene;
    private _resizeObserver: Nullable<Observer<AbstractEngine>> = null;
    private _multiRenderTarget: MultiRenderTarget;
    private _textureTypesAndFormats: { [key: number]: IGeometryBufferTextureTypeAndFormat };
    private _ratioOrDimensions: number | { width: number; height: number };
    private _enableDepth: boolean = true;
    private _enableNormal: boolean = true;
    private _enablePosition: boolean = false;
    private _enableVelocity: boolean = false;
    private _enableVelocityLinear: boolean = false;
    // the eye of a rig whose view is being rendered (see GetEyeIndex): the slot of the velocity history the meshes read and write
    private _velocityEye = 0;
    private _enableReflectivity: boolean = false;
    private _enableScreenspaceDepth: boolean = false;
    private _enableIrradiance: boolean = false;
    private _enableObjectId: boolean = false;
    private _enableMeshBlendTag: boolean = false;
    private _depthFormat: number;
    private _clearColor = new Color4(0, 0, 0, 0);
    private _clearDepthColor = new Color4(0, 0, 0, 1); // sets an invalid value by default - depth in the depth texture is view.z, so 0 is not possible because view.z can't be less than camera.minZ

    private _positionIndex: number = -1;
    private _velocityIndex: number = -1;
    private _velocityLinearIndex: number = -1;
    private _reflectivityIndex: number = -1;
    private _depthIndex: number = -1;
    private _normalIndex: number = -1;
    private _screenspaceDepthIndex: number = -1;
    private _irradianceIndex: number = -1;
    private _objectIdIndex: number = -1;
    private _meshBlendTagIndex: number = -1;
    // Number of color attachments in the layout above. The texture list of the render target cannot give it: it also holds the depth texture
    // where the engine creates one, and MultiRenderTarget.count follows that list once setInternalTexture has been called.
    private _colorAttachmentCount: number = 0;

    private _linkedWithPrePass: boolean = false;
    // the irradiance texture of the renderer while it renders it (see _indexIrradianceTexture)
    private _indexedIrradianceTexture: Nullable<ThinTexture> = null;
    private _prePassRenderer: PrePassRenderer;
    private _attachmentsFromPrePass: number[];
    private _useUbo: boolean;

    protected _cachedDefines: string;

    /**
     * @internal
     * Sets up internal structures to share outputs with PrePassRenderer
     * This method should only be called by the PrePassRenderer itself
     */
    public _linkPrePassRenderer(prePassRenderer: PrePassRenderer) {
        if (this._enableObjectId || this._enableMeshBlendTag) {
            throw new Error("GeometryBufferRenderer: object ID and mesh-blending tag textures are not supported when linked to the PrePassRenderer");
        }

        this._linkedWithPrePass = true;
        this._prePassRenderer = prePassRenderer;
        this._scene._setPreviousWorldMatricesRequired(this, false);
        // the prepass renders the outputs, with the direct light in its irradiance
        this._indexIrradianceTexture(null);

        if (this._multiRenderTarget) {
            // its textures are the prepass's
            this._multiRenderTarget._renderEyeTargetsInMultiview = false;
            // prevents clearing of the RT since it's done by prepass
            this._multiRenderTarget.onClearObservable.clear();
            this._multiRenderTarget.onClearObservable.add(() => {
                // pass
            });
        }
    }

    /**
     * @internal
     * Separates internal structures from PrePassRenderer so the geometry buffer can now operate by itself.
     * This method should only be called by the PrePassRenderer itself
     */
    public _unlinkPrePassRenderer() {
        this._linkedWithPrePass = false;
        this._createRenderTargets();
    }

    /**
     * @internal
     * Resets the geometry buffer layout
     */
    public _resetLayout() {
        this._enableDepth = true;
        this._enableNormal = true;
        this._enablePosition = false;
        this._enableReflectivity = false;
        this._enableVelocity = false;
        this._enableVelocityLinear = false;
        this._enableScreenspaceDepth = false;
        this._enableIrradiance = false;
        this._enableObjectId = false;
        this._enableMeshBlendTag = false;
        this._attachmentsFromPrePass = [];
        this._scene._setPreviousWorldMatricesRequired(this, false);
    }

    /**
     * @internal
     * Replaces a texture in the geometry buffer renderer
     * Useful when linking textures of the prepass renderer
     */
    public _forceTextureType(geometryBufferType: number, index: number) {
        if (geometryBufferType === GeometryBufferRenderer.POSITION_TEXTURE_TYPE) {
            this._positionIndex = index;
            this._enablePosition = true;
        } else if (geometryBufferType === GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE) {
            this._velocityIndex = index;
            this._enableVelocity = true;
        } else if (geometryBufferType === GeometryBufferRenderer.VELOCITY_LINEAR_TEXTURE_TYPE) {
            this._velocityLinearIndex = index;
            this._enableVelocityLinear = true;
        } else if (geometryBufferType === GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE) {
            this._reflectivityIndex = index;
            this._enableReflectivity = true;
        } else if (geometryBufferType === GeometryBufferRenderer.DEPTH_TEXTURE_TYPE) {
            this._depthIndex = index;
            this._enableDepth = true;
        } else if (geometryBufferType === GeometryBufferRenderer.NORMAL_TEXTURE_TYPE) {
            this._normalIndex = index;
            this._enableNormal = true;
        } else if (geometryBufferType === GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE) {
            this._screenspaceDepthIndex = index;
            this._enableScreenspaceDepth = true;
        } else if (geometryBufferType === GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE) {
            this._irradianceIndex = index;
            this._enableIrradiance = true;
        } else if (geometryBufferType === GeometryBufferRenderer.OBJECT_ID_TEXTURE_TYPE) {
            this._objectIdIndex = index;
            this._enableObjectId = true;
        } else if (geometryBufferType === GeometryBufferRenderer.MESH_BLEND_TAG_TEXTURE_TYPE) {
            this._meshBlendTagIndex = index;
            this._enableMeshBlendTag = true;
        }
    }

    /**
     * @internal
     * Sets texture attachments
     * Useful when linking textures of the prepass renderer
     */
    public _setAttachments(attachments: number[]) {
        this._attachmentsFromPrePass = attachments;
    }

    /**
     * @internal
     * Replaces the first texture which is hard coded as a depth texture in the geometry buffer
     * Useful when linking textures of the prepass renderer
     */
    public _linkInternalTexture(internalTexture: InternalTexture) {
        this._multiRenderTarget.setInternalTexture(internalTexture, 0, false);
    }

    /**
     * Gets the render list (meshes to be rendered) used in the G buffer.
     */
    public get renderList() {
        return this._multiRenderTarget.renderList;
    }

    /**
     * Set the render list (meshes to be rendered) used in the G buffer.
     */
    public set renderList(meshes: Nullable<AbstractMesh[]>) {
        this._multiRenderTarget.renderList = meshes;
    }

    /**
     * Gets whether or not G buffer are supported by the running hardware.
     * This requires draw buffer supports
     */
    public get isSupported(): boolean {
        return this._multiRenderTarget.isSupported;
    }

    /**
     * Returns the index of the given texture type in the G-Buffer textures array
     * @param textureType The texture type constant. For example GeometryBufferRenderer.POSITION_TEXTURE_INDEX
     * @returns the index of the given texture type in the G-Buffer textures array
     */
    public getTextureIndex(textureType: number): number {
        switch (textureType) {
            case GeometryBufferRenderer.POSITION_TEXTURE_TYPE:
                return this._positionIndex;
            case GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE:
                return this._velocityIndex;
            case GeometryBufferRenderer.VELOCITY_LINEAR_TEXTURE_TYPE:
                return this._velocityLinearIndex;
            case GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE:
                return this._reflectivityIndex;
            case GeometryBufferRenderer.DEPTH_TEXTURE_TYPE:
                return this._depthIndex;
            case GeometryBufferRenderer.NORMAL_TEXTURE_TYPE:
                return this._normalIndex;
            case GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE:
                return this._screenspaceDepthIndex;
            case GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE:
                return this._irradianceIndex;
            case GeometryBufferRenderer.OBJECT_ID_TEXTURE_TYPE:
                return this._objectIdIndex;
            case GeometryBufferRenderer.MESH_BLEND_TAG_TEXTURE_TYPE:
                return this._meshBlendTagIndex;
            default:
                return -1;
        }
    }

    /**
     * @returns a boolean indicating if object's depths are enabled for the G buffer.
     */
    public get enableDepth(): boolean {
        return this._enableDepth;
    }

    /**
     * Sets whether or not object's depths are enabled for the G buffer.
     */
    public set enableDepth(enable: boolean) {
        this._enableDepth = enable;

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * @returns a boolean indicating if object's normals are enabled for the G buffer.
     */
    public get enableNormal(): boolean {
        return this._enableNormal;
    }

    /**
     * Sets whether or not object's normals are enabled for the G buffer.
     */
    public set enableNormal(enable: boolean) {
        this._enableNormal = enable;

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * @returns a boolean indicating if objects positions are enabled for the G buffer.
     */
    public get enablePosition(): boolean {
        return this._enablePosition;
    }

    /**
     * Sets whether or not objects positions are enabled for the G buffer.
     */
    public set enablePosition(enable: boolean) {
        this._enablePosition = enable;

        // PrePass handles index and texture links
        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * @returns a boolean indicating if objects velocities are enabled for the G buffer.
     */
    public get enableVelocity(): boolean {
        return this._enableVelocity;
    }

    /**
     * Sets whether or not objects velocities are enabled for the G buffer.
     */
    public set enableVelocity(enable: boolean) {
        this._enableVelocity = enable;

        if (!enable) {
            this._previousTransformationMatrices = {};
        }

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * @returns a boolean indicating if object's linear velocities are enabled for the G buffer.
     */
    public get enableVelocityLinear(): boolean {
        return this._enableVelocityLinear;
    }

    /**
     * Sets whether or not object's linear velocities are enabled for the G buffer.
     */
    public set enableVelocityLinear(enable: boolean) {
        this._enableVelocityLinear = enable;

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * Gets a boolean indicating if objects reflectivity are enabled in the G buffer.
     */
    public get enableReflectivity(): boolean {
        return this._enableReflectivity;
    }

    /**
     * Sets whether or not objects reflectivity are enabled for the G buffer.
     * For Metallic-Roughness workflow with ORM texture, we assume that ORM texture is defined according to the default layout:
     * pbr.useRoughnessFromMetallicTextureAlpha = false;
     * pbr.useRoughnessFromMetallicTextureGreen = true;
     * pbr.useMetallnessFromMetallicTextureBlue = true;
     */
    public set enableReflectivity(enable: boolean) {
        this._enableReflectivity = enable;

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * Sets whether or not objects screenspace depth are enabled for the G buffer.
     */
    public get enableScreenspaceDepth(): boolean {
        return this._enableScreenspaceDepth;
    }

    public set enableScreenspaceDepth(enable: boolean) {
        this._enableScreenspaceDepth = enable;

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * Gets a boolean indicating if objects irradiance are enabled in the G buffer.
     */
    public get enableIrradiance(): boolean {
        return this._enableIrradiance;
    }

    /**
     * Sets whether or not objects irradiance are enabled for the G buffer.
     */
    public set enableIrradiance(enable: boolean) {
        this._enableIrradiance = enable;

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * Gets whether object IDs are enabled for the G buffer.
     */
    public get enableObjectId(): boolean {
        return this._enableObjectId;
    }

    /**
     * Sets whether object IDs are enabled for the G buffer.
     *
     * Object ID rendering currently requires a single-sample G buffer.
     * Object ID rendering is not supported when the G buffer is linked to the PrePassRenderer.
     * @see https://playground.babylonjs.com/?version=preview#SQXZ3X#1
     */
    public set enableObjectId(enable: boolean) {
        if (enable && this._linkedWithPrePass) {
            throw new Error("GeometryBufferRenderer: object ID textures are not supported when linked to the PrePassRenderer");
        }

        if (enable && this.samples !== 1) {
            throw new Error("GeometryBufferRenderer: object ID textures currently require samples to be 1");
        }

        if (enable && !this._enableObjectId && !this._linkedWithPrePass) {
            const engine = this._scene.getEngine();
            const maxDrawBuffers = Math.min(engine.getCaps().maxDrawBuffers ?? 1, 8);
            const attachmentCount = this._assignRenderTargetIndices()[0] + 1;
            if (engine.getCaps().drawBuffersExtension && attachmentCount > maxDrawBuffers) {
                throw new Error(`GeometryBufferRenderer: ${attachmentCount} color attachments were requested, but this engine supports at most ${maxDrawBuffers}`);
            }
        }

        this._enableObjectId = enable;
        if (!enable) {
            this._objectIdIndex = -1;
        }

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * Gets whether packed mesh-blending tags are enabled for the G buffer.
     */
    public get enableMeshBlendingTag(): boolean {
        return this._enableMeshBlendTag;
    }

    /**
     * Sets whether packed mesh-blending tags are enabled for the G buffer.
     *
     * Mesh-blending tags use a single-sample R8UI color attachment and are supported on WebGL2 and WebGPU.
     * Transparent rendering remains controlled by renderTransparentMeshes. Applications are responsible for
     * ensuring that transparent draws do not invalidate the SceneColor and geometry-input correspondence required
     * by the mesh-blending pass. On WebGL2, transparent rendering with this output requires per-target blend parameters.
     *
     * Enabling or disabling this output rebuilds the renderer's targets. The application retains ownership
     * of the GeometryBufferRenderer and of every post process that consumes the output.
     */
    public set enableMeshBlendingTag(enable: boolean) {
        if (this._enableMeshBlendTag === enable) {
            return;
        }

        if (enable) {
            const engine = this._scene.getEngine() as ThinEngine;
            if (!_IsMeshBlendingSupported(engine)) {
                throw new Error("GeometryBufferRenderer: mesh-blending tag textures require WebGL2 or WebGPU");
            }
            if (this.renderTransparentMeshes && !_CanBlendWithMeshBlendTag(engine)) {
                throw new Error("GeometryBufferRenderer: transparent mesh-blending tags require per-target blend parameters");
            }
            if (this._linkedWithPrePass) {
                throw new Error("GeometryBufferRenderer: mesh-blending tag textures are not supported when linked to the PrePassRenderer");
            }
            if (this.samples !== 1) {
                throw new Error("GeometryBufferRenderer: mesh-blending tag textures require samples to be 1");
            }
            if (!this._enableMeshBlendTag) {
                const maxDrawBuffers = Math.min(engine.getCaps().maxDrawBuffers ?? 1, 8);
                const attachmentCount = this._assignRenderTargetIndices()[0] + 1;
                if (engine.getCaps().drawBuffersExtension && attachmentCount > maxDrawBuffers) {
                    throw new Error(`GeometryBufferRenderer: ${attachmentCount} color attachments were requested, but this engine supports at most ${maxDrawBuffers}`);
                }
            }
        }

        this._enableMeshBlendTag = enable;
        if (!enable) {
            this._meshBlendTagIndex = -1;
        }

        if (!this._linkedWithPrePass) {
            this.dispose();
            this._createRenderTargets();
        }
    }

    /**
     * This will store a mask in the alpha channel of the irradiance texture to indicate which pixels have
     * scattering and should be taken into account when applying image-based lighting.
     */
    public generateIrradianceWithScatterMask = false;

    /**
     * If set to true (default: false), the depth texture will be cleared with the depth value corresponding to the far plane (1 in normal mode, 0 in reverse depth buffer mode)
     * If set to false, the depth texture is always cleared with 0.
     */
    public useSpecificClearForDepthTexture = false;

    /**
     * Gets the scene associated with the buffer.
     */
    public get scene(): Scene {
        return this._scene;
    }

    /**
     * Gets the ratio used by the buffer during its creation.
     * How big is the buffer related to the main canvas.
     */
    public get ratio(): number {
        return typeof this._ratioOrDimensions === "object" ? 1 : this._ratioOrDimensions;
    }

    /** Shader language used by the material */
    protected _shaderLanguage = ShaderLanguage.GLSL;

    /**
     * Gets the shader language used in this material.
     */
    public get shaderLanguage(): ShaderLanguage {
        return this._shaderLanguage;
    }

    /**
     * @internal
     */
    public static _SceneComponentInitialization: (scene: Scene) => void = (_) => {
        throw _WarnImport("GeometryBufferRendererSceneComponent");
    };

    /**
     * Creates a new G Buffer for the scene
     * @param scene The scene the buffer belongs to
     * @param ratioOrDimensions How big is the buffer related to the main canvas (default: 1). You can also directly pass a width and height for the generated textures
     * @param depthFormat Format of the depth texture (default: Constants.TEXTUREFORMAT_DEPTH16)
     * @param textureTypesAndFormats The types, formats and optional sampling modes of textures to create as render targets.
     * If not provided, all textures will be RGBA and float or half float, depending on the engine capabilities.
     */
    constructor(
        scene: Scene,
        ratioOrDimensions: number | { width: number; height: number } = 1,
        depthFormat = Constants.TEXTUREFORMAT_DEPTH16,
        textureTypesAndFormats?: { [key: number]: IGeometryBufferTextureTypeAndFormat }
    ) {
        this._scene = scene;
        this._ratioOrDimensions = ratioOrDimensions;
        this._useUbo = scene.getEngine().supportsUniformBuffers;
        this._depthFormat = depthFormat;
        this._textureTypesAndFormats = textureTypesAndFormats || {};

        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        this._initShaderSourceAsync();

        RegisterGeometryBufferRendererSceneComponent(GeometryBufferRenderer);
        GeometryBufferRenderer._SceneComponentInitialization(this._scene);

        // Render target
        this._createRenderTargets();
    }

    private _shadersLoaded = false;

    private async _initShaderSourceAsync() {
        const engine = this._scene.getEngine();

        if (engine.isWebGPU && !GeometryBufferRenderer.ForceGLSL) {
            this._shaderLanguage = ShaderLanguage.WGSL;

            await Promise.all([import("../ShadersWGSL/geometry.vertex"), import("../ShadersWGSL/geometry.fragment")]);
        } else {
            await Promise.all([import("../Shaders/geometry.vertex"), import("../Shaders/geometry.fragment")]);
        }

        this._shadersLoaded = true;
    }

    /**
     * Tells how a material displaces the coordinates of its textures with its parallax: only StandardMaterial and PBRMaterial have
     * a parallax, under the conditions of their PARALLAX define, with a scale that displaces the coordinates.
     * @param material the material of the submesh
     * @returns 0 without parallax, 1 for the parallax offset, 2 for the parallax occlusion
     */
    private _getMaterialParallaxMode(material: any): number {
        if (
            !material.useParallax ||
            material.parallaxScaleBias === 0 ||
            !material.bumpTexture ||
            !MaterialFlags.BumpTextureEnabled ||
            !this._scene.getEngine().getCaps().standardDerivatives
        ) {
            return 0;
        }
        const className = material.getClassName();
        if (className === "PBRMaterial") {
            if (material.disableBumpMap || !material.albedoTexture || !MaterialFlags.DiffuseTextureEnabled) {
                return 0;
            }
        } else if (className !== "StandardMaterial") {
            return 0;
        }
        return material.useParallaxOcclusion ? 2 : 1;
    }

    /**
     * Tells how the geometry pass displaces the coordinates of the material's textures: as the material's parallax does (see
     * _getMaterialParallaxMode), from the direction to the eye of the view it renders (the scene UBO's eye position), so that its
     * normals and reflectivity are those of the color pass, for each eye in stereo. The geometry pass has no vertex tangents: on a
     * mesh with tangents, the material displaces the coordinates in their frame, which the geometry pass can't reproduce (it derives
     * its frame from the bump texture's coordinates), so it leaves the parallax out there, and wherever reproduceMaterialParallax is false.
     * @param material the material of the submesh
     * @param mesh the mesh rendered
     * @returns 0 without parallax, 1 for the parallax offset, 2 for the parallax occlusion
     */
    private _getParallaxMode(material: any, mesh: AbstractMesh): number {
        return !this.reproduceMaterialParallax || mesh.isVerticesDataPresent(VertexBuffer.TangentKind) ? 0 : this._getMaterialParallaxMode(material);
    }

    /**
     * Tells which of the glossiness sources of a PBRMaterial's reflectivity texture, other than its alpha, the G buffer reproduces:
     * those the material uses while specular textures are enabled, as far as the geometry pass can sample them where the material
     * does. It displaces texture coordinates as the material's parallax does, except on a mesh with vertex tangents (see
     * _getParallaxMode), and doesn't break their repetition as its texture repetition modes do, so it keeps the micro-surface alone
     * where it can't displace them as the material, and under texture repetition, and it leaves out a source whose UV set the mesh
     * doesn't have.
     * @param material the PBRMaterial, with a reflectivity texture
     * @param mesh the mesh rendered
     * @returns whether it reproduces the automatic micro-surface, and the micro-surface texture
     */
    private _getMicroSurfaceSources(material: any, mesh: AbstractMesh): { automatic: boolean; map: boolean } {
        const scene = this._scene;
        const engine = scene.getEngine();
        if (material.useMicroSurfaceFromReflectivityMapAlpha || !scene.texturesEnabled || !MaterialFlags.SpecularTextureEnabled) {
            return NoMicroSurfaceSources;
        }
        // The conditions of PBRMaterial's TEXTURE_REPETITION_MODE define, under which it samples both textures with TEXRD
        const textureRepetition = material.textureRepetitionMode !== Constants.TEXTURE_REPETITION_NONE && (engine.version > 1 || engine.isWebGPU);
        // The material's parallax, where the geometry pass can't reproduce it
        const unreproducedParallax = this._getMaterialParallaxMode(material) !== 0 && this._getParallaxMode(material, mesh) === 0;
        if (textureRepetition || unreproducedParallax) {
            return NoMicroSurfaceSources;
        }
        // The automatic micro-surface derives from the reflectivity texture's color as the geometry pass samples it, with the first
        // two UV sets only, as all the textures it writes. The micro-surface texture, which only the glossiness reads, brings any of
        // the material's UV sets.
        const automatic = material.useAutoMicroSurfaceFromReflectivityMap && HasUVSet(material.reflectivityTexture, mesh, 2);
        const map = HasUVSet(material.microSurfaceTexture, mesh, UVKinds.length);
        return MicroSurfaceSources[(automatic ? 1 : 0) + (map ? 2 : 0)];
    }

    /**
     * Checks whether everything is ready to render a submesh to the G buffer.
     * @param subMesh the submesh to check readiness for
     * @param useInstances is the mesh drawn using instance or not
     * @returns true if ready otherwise false
     */
    public isReady(subMesh: SubMesh, useInstances: boolean): boolean {
        if (!this._shadersLoaded) {
            return false;
        }

        const material = <any>subMesh.getMaterial();

        if (material && material.disableDepthWrite) {
            return false;
        }

        // Gaussian Splatting meshes store splat indices in position.z (not world-space Z).
        // The generic geometry.vertex shader misreads this as world coordinates, producing
        // garbage positions and normals, and thus they should be excluded from the G-buffer
        // rendering.
        if (_IsGaussianSplattingMesh(subMesh.getMesh())) {
            return false;
        }

        const defines = [];
        const attribs = [VertexBuffer.PositionKind];
        const mesh = subMesh.getMesh();
        const useBakedVertexAnimation = mesh.bakedVertexAnimationManager?.isEnabled;
        const hasNormals = mesh.isVerticesDataPresent(VertexBuffer.NormalKind);

        if (hasNormals) {
            defines.push("#define HAS_NORMAL_ATTRIBUTE");
            attribs.push(VertexBuffer.NormalKind);
        }

        let uv1 = false;
        let uv2 = false;
        const color = false;
        let microSurfaceMap: Nullable<BaseTexture> = null;
        // Where the UV set the micro-surface texture brings, if it brings one, goes in attribs
        let microSurfaceUVIndex = -1;

        if (material) {
            let needUv = false;
            // Alpha test
            const needAlphaTest = material.needAlphaTestingForMesh(mesh);
            const redChannelAlphaTexture = needAlphaTest ? material._getRedChannelAlphaTestTexture() : null;
            const alphaTexture = needAlphaTest ? (redChannelAlphaTexture ?? material.getAlphaTestTexture()) : null;
            if (alphaTexture) {
                defines.push("#define ALPHATEST");
                // Only the first two UV sets are available: a texture on a later set is sampled, untransformed, with the second
                // set if the mesh has one, or else the first, as for every material.
                defines.push(`#define ALPHATEST_UV${alphaTexture.coordinatesIndex + 1}`);
                if (redChannelAlphaTexture) {
                    defines.push("#define ALPHAFROMRED");
                }
                if (material._alphaTestsAllPassesAlike()) {
                    defines.push("#define ALPHATESTFACTOR");
                }
                needUv = true;
            }

            // Normal map texture
            if ((material.bumpTexture || material.normalTexture || material.geometryNormalTexture) && MaterialFlags.BumpTextureEnabled) {
                const texture = material.bumpTexture || material.normalTexture || material.geometryNormalTexture;
                defines.push("#define BUMP");
                defines.push(`#define BUMP_UV${texture.coordinatesIndex + 1}`);
                // A two-channel normal map stores X and Y: the shader rebuilds Z, as the material does. An object space normal has no
                // sign to rebuild Z from.
                if (IsTwoChannelTexture(texture) && !material.useObjectSpaceNormalMap) {
                    defines.push("#define BUMP_TWOCHANNEL");
                }
                needUv = true;

                // The material's parallax, which displaces the coordinates of the textures from the direction to the eye
                const parallaxMode = this._getParallaxMode(material, mesh);
                if (parallaxMode) {
                    defines.push("#define PARALLAX");
                    if (parallaxMode === 2) {
                        defines.push("#define PARALLAXOCCLUSION");
                    }
                    if (this._scene.useRightHandedSystem) {
                        defines.push("#define PARALLAX_RHS");
                    }
                }
            }

            if (this._enableReflectivity) {
                let metallicWorkflow = false;
                // for PBR materials: cf. https://doc.babylonjs.com/features/featuresDeepDive/materials/using/masterPBR
                if (material.getClassName() === "PBRMetallicRoughnessMaterial") {
                    // if it is a PBR material in MetallicRoughness Mode:
                    if (material.metallicRoughnessTexture) {
                        defines.push("#define ORMTEXTURE");
                        defines.push(`#define REFLECTIVITY_UV${material.metallicRoughnessTexture.coordinatesIndex + 1}`);
                        defines.push("#define METALLICWORKFLOW");
                        needUv = true;
                        metallicWorkflow = true;
                    }
                    // null or undefined
                    if (material.metallic != null) {
                        defines.push("#define METALLIC");
                        defines.push("#define METALLICWORKFLOW");
                        metallicWorkflow = true;
                    }
                    // null or undefined
                    if (material.roughness != null) {
                        defines.push("#define ROUGHNESS");
                        defines.push("#define METALLICWORKFLOW");
                        metallicWorkflow = true;
                    }
                    if (metallicWorkflow) {
                        if (material.baseTexture) {
                            defines.push("#define ALBEDOTEXTURE");
                            defines.push(`#define ALBEDO_UV${material.baseTexture.coordinatesIndex + 1}`);
                            if (material.baseTexture.gammaSpace) {
                                defines.push("#define GAMMAALBEDO");
                            }
                            needUv = true;
                        }
                        if (material.baseColor) {
                            defines.push("#define ALBEDOCOLOR");
                        }
                    }
                } else if (material.getClassName() === "PBRSpecularGlossinessMaterial") {
                    // if it is a PBR material in Specular/Glossiness Mode:
                    if (material.specularGlossinessTexture) {
                        defines.push("#define SPECULARGLOSSINESSTEXTURE");
                        defines.push(`#define REFLECTIVITY_UV${material.specularGlossinessTexture.coordinatesIndex + 1}`);
                        // As the material, which ignores the texture's glossiness while specular textures are disabled
                        if (!this._scene.texturesEnabled || !MaterialFlags.SpecularTextureEnabled) {
                            defines.push("#define REFLECTIVITY_ALPHA_UNUSED");
                        }
                        needUv = true;
                        if (material.specularGlossinessTexture.gammaSpace) {
                            defines.push("#define GAMMAREFLECTIVITYTEXTURE");
                        }
                    } else {
                        if (material.specularColor) {
                            defines.push("#define REFLECTIVITYCOLOR");
                        }
                    }
                    // null or undefined
                    if (material.glossiness != null) {
                        defines.push("#define GLOSSINESS");
                    }
                } else if (material.getClassName() === "PBRMaterial") {
                    // if it is the bigger PBRMaterial
                    if (material.metallicTexture) {
                        defines.push("#define ORMTEXTURE");
                        defines.push(`#define REFLECTIVITY_UV${material.metallicTexture.coordinatesIndex + 1}`);
                        defines.push("#define METALLICWORKFLOW");
                        needUv = true;
                        metallicWorkflow = true;
                    }
                    // null or undefined
                    if (material.metallic != null) {
                        defines.push("#define METALLIC");
                        defines.push("#define METALLICWORKFLOW");
                        metallicWorkflow = true;
                    }

                    // null or undefined
                    if (material.roughness != null) {
                        defines.push("#define ROUGHNESS");
                        defines.push("#define METALLICWORKFLOW");
                        metallicWorkflow = true;
                    }

                    if (metallicWorkflow) {
                        if (material.albedoTexture) {
                            defines.push("#define ALBEDOTEXTURE");
                            defines.push(`#define ALBEDO_UV${material.albedoTexture.coordinatesIndex + 1}`);
                            if (material.albedoTexture.gammaSpace) {
                                defines.push("#define GAMMAALBEDO");
                            }
                            needUv = true;
                        }
                        if (material.albedoColor) {
                            defines.push("#define ALBEDOCOLOR");
                        }
                    } else {
                        // SpecularGlossiness Model
                        if (material.reflectivityTexture) {
                            defines.push("#define SPECULARGLOSSINESSTEXTURE");
                            defines.push(`#define REFLECTIVITY_UV${material.reflectivityTexture.coordinatesIndex + 1}`);
                            if (material.reflectivityTexture.gammaSpace) {
                                defines.push("#define GAMMAREFLECTIVITYTEXTURE");
                            }
                            // As the material, which reads its glossiness from the texture's alpha, or else derives it from the
                            // texture's color and from its micro-surface texture, while specular textures are enabled
                            if (!material.useMicroSurfaceFromReflectivityMapAlpha || !this._scene.texturesEnabled || !MaterialFlags.SpecularTextureEnabled) {
                                defines.push("#define REFLECTIVITY_ALPHA_UNUSED");
                            }
                            const microSurfaceSources = this._getMicroSurfaceSources(material, mesh);
                            if (microSurfaceSources.automatic) {
                                defines.push("#define MICROSURFACEAUTOMATIC");
                            }
                            if (microSurfaceSources.map) {
                                // Kept once all the attributes are known, if the engine can draw with them
                                microSurfaceMap = material.microSurfaceTexture;
                            }
                            needUv = true;
                        } else if (material.reflectivityColor) {
                            defines.push("#define REFLECTIVITYCOLOR");
                        }
                        // null or undefined
                        if (material.microSurface != null) {
                            defines.push("#define GLOSSINESS");
                        }
                    }
                } else if (material.getClassName() === "StandardMaterial") {
                    // if StandardMaterial:
                    if (material.specularTexture) {
                        defines.push("#define REFLECTIVITYTEXTURE");
                        defines.push(`#define REFLECTIVITY_UV${material.specularTexture.coordinatesIndex + 1}`);
                        if (material.specularTexture.gammaSpace) {
                            defines.push("#define GAMMAREFLECTIVITYTEXTURE");
                        }
                        needUv = true;
                    }
                    if (material.specularColor) {
                        defines.push("#define REFLECTIVITYCOLOR");
                    }
                } else if (material.getClassName() === "OpenPBRMaterial") {
                    const openpbrMaterial = material as OpenPBRMaterial;

                    defines.push("#define METALLIC");
                    defines.push("#define ROUGHNESS");
                    if (openpbrMaterial._useRoughnessFromMetallicTextureGreen && openpbrMaterial.baseMetalnessTexture) {
                        defines.push("#define ORMTEXTURE");
                        defines.push(`#define REFLECTIVITY_UV${openpbrMaterial.baseMetalnessTexture.coordinatesIndex + 1}`);
                        needUv = true;
                    } else if (openpbrMaterial.baseMetalnessTexture) {
                        defines.push("#define METALLIC_TEXTURE");
                        defines.push(`#define METALLIC_UV${openpbrMaterial.baseMetalnessTexture.coordinatesIndex + 1}`);
                        needUv = true;
                    } else if (openpbrMaterial.specularRoughnessTexture) {
                        defines.push("#define ROUGHNESS_TEXTURE");
                        defines.push(`#define ROUGHNESS_UV${openpbrMaterial.specularRoughnessTexture.coordinatesIndex + 1}`);
                        needUv = true;
                    }

                    if (openpbrMaterial.baseColorTexture) {
                        defines.push("#define ALBEDOTEXTURE");
                        defines.push(`#define ALBEDO_UV${openpbrMaterial.baseColorTexture.coordinatesIndex + 1}`);
                        if (openpbrMaterial.baseColorTexture.gammaSpace) {
                            defines.push("#define GAMMAALBEDO");
                        }
                        needUv = true;
                    }
                    if (openpbrMaterial.baseColor) {
                        defines.push("#define ALBEDOCOLOR");
                    }
                }
            }

            if (this._enableIrradiance && this.generateIrradianceWithScatterMask) {
                defines.push("#define IRRADIANCE_SCATTER_MASK");
                if (material.getClassName() === "OpenPBRMaterial") {
                    const openpbrMaterial = material as OpenPBRMaterial;
                    if (openpbrMaterial.subsurfaceWeight > 0) {
                        if (openpbrMaterial.subsurfaceWeightTexture) {
                            defines.push("#define SUBSURFACE_WEIGHT");
                            defines.push(`#define SUBSURFACE_WEIGHT_UV${openpbrMaterial.subsurfaceWeightTexture.coordinatesIndex + 1}`);
                            needUv = true;
                        }
                    }
                    if (openpbrMaterial.transmissionWeight > 0) {
                        if (openpbrMaterial.transmissionWeightTexture) {
                            defines.push("#define TRANSMISSION_WEIGHT");
                            defines.push(`#define TRANSMISSION_WEIGHT_UV${openpbrMaterial.transmissionWeightTexture.coordinatesIndex + 1}`);
                            needUv = true;
                        }
                    }
                }
            }

            if (needUv) {
                defines.push("#define NEED_UV");
                if (mesh.isVerticesDataPresent(VertexBuffer.UVKind)) {
                    attribs.push(VertexBuffer.UVKind);
                    defines.push("#define UV1");
                    uv1 = true;
                }
                if (mesh.isVerticesDataPresent(VertexBuffer.UV2Kind)) {
                    attribs.push(VertexBuffer.UV2Kind);
                    defines.push("#define UV2");
                    uv2 = true;
                }
                // The micro-surface texture brings its UV set when it is a later one, which only it reads. It goes preferably
                // next to the other UV sets, so that WebGPU reads it with them when the mesh interleaves them in one buffer, once the
                // other attributes are known.
                if (microSurfaceMap && microSurfaceMap.coordinatesIndex > 1) {
                    microSurfaceUVIndex = attribs.length;
                }
            }
        }

        // Buffers
        if (this._enableDepth) {
            defines.push("#define DEPTH");
            defines.push("#define DEPTH_INDEX " + this._depthIndex);
        }

        if (this._enableNormal) {
            defines.push("#define NORMAL");
            defines.push("#define NORMAL_INDEX " + this._normalIndex);
        }

        if (this._enablePosition) {
            defines.push("#define POSITION");
            defines.push("#define POSITION_INDEX " + this._positionIndex);
        }

        // VAT has no previous bone matrices; keep the rigid-body velocity path for these meshes.
        const useBonesVelocity = (this._enableVelocity || this._enableVelocityLinear) && !useBakedVertexAnimation && this.excludedSkinnedMeshesFromVelocity.indexOf(mesh) === -1;
        if (this._enableVelocity) {
            defines.push("#define VELOCITY");
            defines.push("#define VELOCITY_INDEX " + this._velocityIndex);
        }

        if (this._enableVelocityLinear) {
            defines.push("#define VELOCITY_LINEAR");
            defines.push("#define VELOCITY_LINEAR_INDEX " + this._velocityLinearIndex);
        }

        if (useBonesVelocity) {
            defines.push("#define BONES_VELOCITY_ENABLED");
        }

        if (this._enableReflectivity) {
            defines.push("#define REFLECTIVITY");
            defines.push("#define REFLECTIVITY_INDEX " + this._reflectivityIndex);
        }

        if (this._enableScreenspaceDepth) {
            if (this._screenspaceDepthIndex !== -1) {
                defines.push("#define SCREENSPACE_DEPTH_INDEX " + this._screenspaceDepthIndex);
                defines.push("#define SCREENSPACE_DEPTH");
            }
        }

        if (this._enableIrradiance) {
            if (this._irradianceIndex !== -1) {
                defines.push("#define IRRADIANCE_INDEX " + this._irradianceIndex);
                defines.push("#define IRRADIANCE");

                // Check if scene has IBL setup
                const scene = this._scene;
                if (scene.environmentTexture) {
                    const iblDefines: any = {};
                    let realtime = false;
                    let realtimeQuality: number = 0;
                    if (
                        material.getClassName() === "OpenPBRMaterial" ||
                        material.getClassName() === "StandardMaterial" ||
                        material.getClassName() === "PBRMetallicRoughnessMaterial" ||
                        material.getClassName() === "PBRSpecularGlossinessMaterial" ||
                        material.getClassName() === "PBRMaterial"
                    ) {
                        realtime = material.realtimeFiltering ? true : false;
                        realtimeQuality = material.realtimeFilteringQuality || 0;
                    }
                    PrepareDefinesForIBL(scene, scene.environmentTexture, iblDefines, realtime, realtimeQuality, true);
                    for (const define in iblDefines) {
                        if (iblDefines[define]) {
                            defines.push("#define " + define);
                        }
                    }
                    if (!iblDefines.USEIRRADIANCEMAP) {
                        defines.push("#define SPHERICAL_HARMONICS");
                    }

                    const iblShadowsPipeline = scene.postProcessRenderPipelineManager.supportedPipelines.find((p) => p.getClassName() === "IBLShadowsRenderPipeline");
                    if (iblShadowsPipeline) {
                        const pipeline = iblShadowsPipeline as IblShadowsRenderPipeline;
                        const shadowTexture = pipeline._getAccumulatedTexture();
                        if (shadowTexture) {
                            defines.push("#define IBL_SHADOW_TEXTURE");
                            if (pipeline.coloredShadows) {
                                defines.push("#define COLORED_IBL_SHADOWS");
                            }
                        }
                    }
                }
            }
        }

        if (this._enableObjectId) {
            defines.push("#define OBJECT_ID");
            defines.push("#define OBJECT_ID_INDEX " + this._objectIdIndex);
        }

        if (this._enableMeshBlendTag) {
            defines.push("#define MESH_BLEND_TAG");
            defines.push("#define MESH_BLEND_TAG_INDEX " + this._meshBlendTagIndex);
        }

        if (this.generateNormalsInWorldSpace) {
            defines.push("#define NORMAL_WORLDSPACE");
        }

        if (this._normalsAreUnsigned) {
            defines.push("#define ENCODE_NORMAL");
        }

        // Bones
        if (mesh.useBones && mesh.computeBonesUsingShaders && mesh.skeleton) {
            attribs.push(VertexBuffer.MatricesIndicesKind);
            attribs.push(VertexBuffer.MatricesWeightsKind);
            if (mesh.numBoneInfluencers > 4) {
                attribs.push(VertexBuffer.MatricesIndicesExtraKind);
                attribs.push(VertexBuffer.MatricesWeightsExtraKind);
            }
            defines.push("#define NUM_BONE_INFLUENCERS " + mesh.numBoneInfluencers);
            defines.push("#define BONETEXTURE " + mesh.skeleton.isUsingTextureForMatrices);
            defines.push("#define BonesPerMesh " + (mesh.skeleton.bones.length + 1));
        } else {
            defines.push("#define NUM_BONE_INFLUENCERS 0");
            defines.push("#define BONETEXTURE false");
            defines.push("#define BonesPerMesh 0");
        }

        // Morph targets
        const numMorphInfluencers = mesh.morphTargetManager
            ? PrepareDefinesAndAttributesForMorphTargets(
                  mesh.morphTargetManager,
                  defines,
                  attribs,
                  mesh,
                  true, // usePositionMorph
                  true, // useNormalMorph
                  false, // useTangentMorph
                  uv1, // useUVMorph
                  uv2, // useUV2Morph
                  color // useColorMorph
              )
            : 0;

        // Instances. Their attributes come from buffers of their own: the four rows of the world matrix from one, those of the
        // previous world matrix from another, and the baked vertex animation settings from a third.
        const meshAttributeCount = attribs.length;
        let instanceVertexBufferCount = 0;
        if (useInstances) {
            defines.push("#define INSTANCES");
            const needsPreviousMatrices = this._enableVelocity || this._enableVelocityLinear;
            PushAttributesForInstances(attribs, needsPreviousMatrices);
            instanceVertexBufferCount = needsPreviousMatrices ? 2 : 1;
            if (subMesh.getRenderingMesh().hasThinInstances) {
                defines.push("#define THIN_INSTANCES");
            }
        }

        if (useBakedVertexAnimation) {
            defines.push("#define BAKED_VERTEX_ANIMATION_TEXTURE");
            if (useInstances) {
                attribs.push("bakedVertexAnimationSettingsInstanced");
                instanceVertexBufferCount++;
            }
        }

        // Setup textures count
        if (this._linkedWithPrePass) {
            defines.push("#define SCENE_MRT_COUNT " + this._attachmentsFromPrePass.length);
        } else {
            defines.push("#define SCENE_MRT_COUNT " + this._colorAttachmentCount);
        }

        PrepareStringDefinesForClipPlanes(material, this._scene, defines);

        const camera = this._multiRenderTarget.activeCamera ?? this._scene.activeCamera;
        const colorPassId = this._scene._getColorRenderPassId(camera);
        const colorMaterial = subMesh.getMaterial(true, colorPassId) ?? material;
        if (colorMaterial?._usesWorldViewProjectionForGeometryPass?.(subMesh, colorPassId, useInstances)) {
            defines.push("#define PROJECT_WORLD_VIEW_PROJECTION");
        }

        const engine = this._scene.getEngine();

        // The micro-surface texture, once the other attributes are known. The UV set it brings goes next to the other UV sets or, where
        // it doesn't fit within what the engine can draw with there, after the mesh's other attributes. When it fits in neither place,
        // it is left out with that set, keeping the scalar micro-surface, rather than failing the effect or the draw and dropping the
        // mesh from the G buffer.
        if (microSurfaceMap) {
            let fits = true;
            if (microSurfaceUVIndex !== -1) {
                const index = AddMeshAttribute(
                    engine,
                    attribs,
                    UVKinds[microSurfaceMap.coordinatesIndex],
                    microSurfaceUVIndex,
                    subMesh.getRenderingMesh(),
                    meshAttributeCount,
                    instanceVertexBufferCount
                );
                fits = index !== -1;
                if (fits) {
                    // Where the UV set goes, so that meshes with it in different places don't share an effect.
                    defines.push(`#define MICROSURFACEMAP_ATTRIBUTE ${index}`);
                }
            }
            if (fits) {
                defines.push("#define MICROSURFACEMAP");
                defines.push(`#define MICROSURFACEMAP_UV${microSurfaceMap.coordinatesIndex + 1}`);
            }
        }

        // Get correct effect
        const drawWrapper = subMesh._getDrawWrapper(undefined, true)!;
        const cachedDefines = drawWrapper.defines;
        const join = defines.join("\n");
        if (cachedDefines !== join) {
            drawWrapper._takeEffect(
                engine.createEffect(
                    "geometry",
                    {
                        attributes: attribs,
                        uniformsNames: Uniforms,
                        samplers: Samplers,
                        defines: join,
                        onCompiled: null,
                        fallbacks: null,
                        onError: null,
                        uniformBuffersNames: ["Scene"],
                        indexParameters: { buffersCount: this._multiRenderTarget.textures.length - 1, maxSimultaneousMorphTargets: numMorphInfluencers },
                        shaderLanguage: this.shaderLanguage,
                    },
                    engine
                ),
                join
            );
        }

        return drawWrapper.effect!.isReady();
    }

    /**
     * Gets the current underlying G Buffer.
     * @returns the buffer
     */
    public getGBuffer(): MultiRenderTarget {
        return this._multiRenderTarget;
    }

    /**
     * Gets the number of samples used to render the buffer (anti aliasing).
     */
    public get samples(): number {
        return this._multiRenderTarget.samples;
    }

    /**
     * Sets the number of samples used to render the buffer (anti aliasing).
     */
    public set samples(value: number) {
        if (this._enableObjectId && value !== 1) {
            throw new Error("GeometryBufferRenderer: object ID textures currently require samples to be 1");
        }
        if (this._enableMeshBlendTag && value !== 1) {
            throw new Error("GeometryBufferRenderer: mesh-blending tag textures require samples to be 1");
        }

        this._multiRenderTarget.samples = value;
    }

    /**
     * Disposes the renderer and frees up associated resources.
     */
    public dispose(): void {
        this._scene._setPreviousWorldMatricesRequired(this, false);
        if (this._resizeObserver) {
            const engine = this._scene.getEngine();
            engine.onResizeObservable.remove(this._resizeObserver);
            this._resizeObserver = null;
        }
        if (this._multiRenderTarget?.renderTarget && this.scene.getEngine()._currentRenderTarget === this._multiRenderTarget.renderTarget) {
            this.scene.getEngine().unBindFramebuffer(this._multiRenderTarget?.renderTarget);
        }
        const gBuffer = this.getGBuffer();
        // (its textures, released, leave the index)
        gBuffer.dispose();
        gBuffer._onTexturesChanged = null;
    }

    /**
     * Records the irradiance texture of the geometry buffer in the index the materials look up, while the renderer renders it itself.
     * @param textures defines the textures of the geometry buffer, or null once they are released
     */
    private _indexIrradianceTexture(textures: Nullable<ThinTexture[]>): void {
        const index = GeometryBufferRenderer._IrradianceTexturesWithoutDirectLight;
        if (this._indexedIrradianceTexture) {
            index.delete(this._indexedIrradianceTexture);
        }
        const texture = (this._enableIrradiance && !this._linkedWithPrePass && textures?.[this._irradianceIndex]) || null;
        if (texture) {
            index.add(texture);
        }
        this._indexedIrradianceTexture = texture;
    }

    private _assignRenderTargetIndices(): [number, string[], Array<IGeometryBufferTextureTypeAndFormat | undefined>] {
        const textureNames: string[] = [];
        const textureTypesAndFormats: Array<IGeometryBufferTextureTypeAndFormat | undefined> = [];
        let count = 0;

        if (this._enableDepth) {
            this._depthIndex = count;
            count++;
            textureNames.push("gBuffer_Depth");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.DEPTH_TEXTURE_TYPE]);
        }

        if (this._enableNormal) {
            this._normalIndex = count;
            count++;
            textureNames.push("gBuffer_Normal");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.NORMAL_TEXTURE_TYPE]);
        }

        if (this._enablePosition) {
            this._positionIndex = count;
            count++;
            textureNames.push("gBuffer_Position");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.POSITION_TEXTURE_TYPE]);
        }

        if (this._enableVelocity) {
            this._velocityIndex = count;
            count++;
            textureNames.push("gBuffer_Velocity");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE]);
        }

        if (this._enableVelocityLinear) {
            this._velocityLinearIndex = count;
            count++;
            textureNames.push("gBuffer_VelocityLinear");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.VELOCITY_LINEAR_TEXTURE_TYPE]);
        }

        if (this._enableReflectivity) {
            this._reflectivityIndex = count;
            count++;
            textureNames.push("gBuffer_Reflectivity");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE]);
        }

        if (this._enableScreenspaceDepth) {
            this._screenspaceDepthIndex = count;
            count++;
            textureNames.push("gBuffer_ScreenspaceDepth");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE]);
        }

        if (this._enableIrradiance) {
            this._irradianceIndex = count;
            count++;
            textureNames.push("gBuffer_Irradiance");
            textureTypesAndFormats.push(this._textureTypesAndFormats[GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE]);
        }

        if (this._enableObjectId) {
            this._objectIdIndex = count;
            count++;
            textureNames.push("gBuffer_ObjectId");
            textureTypesAndFormats.push({
                textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
                textureFormat: Constants.TEXTUREFORMAT_RGBA,
                samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            });
        }

        if (this._enableMeshBlendTag) {
            this._meshBlendTagIndex = count;
            count++;
            textureNames.push("gBuffer_MeshBlendTag");
            textureTypesAndFormats.push({
                textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
                textureFormat: Constants.TEXTUREFORMAT_RED_INTEGER,
                samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            });
        }

        this._colorAttachmentCount = count;

        return [count, textureNames, textureTypesAndFormats];
    }

    protected _createRenderTargets(): void {
        const engine = this._scene.getEngine();
        const [count, textureNames, textureTypesAndFormat] = this._assignRenderTargetIndices();

        const maxDrawBuffers = Math.min(engine.getCaps().maxDrawBuffers ?? 1, 8);
        if (engine.getCaps().drawBuffersExtension && count > maxDrawBuffers) {
            throw new Error(`GeometryBufferRenderer: ${count} color attachments were requested, but this engine supports at most ${maxDrawBuffers}`);
        }

        let type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        if (engine._caps.textureFloat && engine._caps.textureFloatLinearFiltering) {
            type = Constants.TEXTURETYPE_FLOAT;
        } else if (engine._caps.textureHalfFloat && engine._caps.textureHalfFloatLinearFiltering) {
            type = Constants.TEXTURETYPE_HALF_FLOAT;
        }

        const dimensions = this._getRenderTargetDimensions();

        const textureTypes: number[] = [];
        const textureFormats: number[] = [];
        const samplingModes: number[] = [];

        for (const typeAndFormat of textureTypesAndFormat) {
            if (typeAndFormat) {
                textureTypes.push(typeAndFormat.textureType);
                textureFormats.push(typeAndFormat.textureFormat);
                samplingModes.push(typeAndFormat.samplingMode ?? Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
            } else {
                textureTypes.push(type);
                textureFormats.push(Constants.TEXTUREFORMAT_RGBA);
                samplingModes.push(Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
            }
        }

        const normalType = textureTypes[this._normalIndex];
        this._normalsAreUnsigned = normalType === Constants.TEXTURETYPE_UNSIGNED_INT_2_10_10_10_REV || normalType === Constants.TEXTURETYPE_UNSIGNED_INT_10F_11F_11F_REV;

        this._multiRenderTarget = new MultiRenderTarget(
            "gBuffer",
            dimensions,
            count,
            this._scene,
            { generateMipMaps: false, generateDepthTexture: true, types: textureTypes, formats: textureFormats, samplingModes, depthTextureFormat: this._depthFormat },
            textureNames.concat("gBuffer_DepthBuffer")
        );
        if (!this.isSupported) {
            return;
        }
        // MultiRenderTarget.updateCount creates the textures again, and disposing the geometry buffer releases them
        const gBuffer = this._multiRenderTarget;
        gBuffer._onTexturesChanged = (textures) => {
            // (a geometry buffer the renderer no longer uses, after it unlinks from the prepass, changes nothing)
            if (gBuffer === this._multiRenderTarget) {
                this._indexIrradianceTexture(textures);
            }
        };
        this._indexIrradianceTexture(gBuffer.textures);
        this._scene._setPreviousWorldMatricesRequired(this, !this._linkedWithPrePass && (this._enableVelocity || this._enableVelocityLinear));
        this._multiRenderTarget.wrapU = Texture.CLAMP_ADDRESSMODE;
        this._multiRenderTarget.wrapV = Texture.CLAMP_ADDRESSMODE;
        this._multiRenderTarget.refreshRate = 1;
        this._multiRenderTarget.renderParticles = false;
        this._multiRenderTarget.renderList = null;
        // with multiview, it holds the view of each eye, for the post-processes of each eye and the materials of both
        this._multiRenderTarget._renderEyeTargetsInMultiview = !this._linkedWithPrePass;

        // Depth is always the first texture in the geometry buffer renderer!
        const layoutAttachmentsAll = [true];
        const layoutAttachmentsAllButDepth = [false];
        const layoutAttachmentsDepthOnly = [true];

        for (let i = 1; i < count; ++i) {
            layoutAttachmentsAll.push(true);
            layoutAttachmentsDepthOnly.push(false);
            layoutAttachmentsAllButDepth.push(true);
        }

        const attachmentsAll = engine.buildTextureLayout(layoutAttachmentsAll);
        const attachmentsAllButDepth = engine.buildTextureLayout(layoutAttachmentsAllButDepth);
        const attachmentsDepthOnly = engine.buildTextureLayout(layoutAttachmentsDepthOnly);

        this._multiRenderTarget.onClearObservable.add((engine) => {
            const colorAttachments = this.useSpecificClearForDepthTexture ? attachmentsAllButDepth : attachmentsAll;
            engine.clearAttachments(this._clearColor, colorAttachments, true, true, true);
            if (this.useSpecificClearForDepthTexture) {
                engine.clearAttachments(this._clearDepthColor, attachmentsDepthOnly, true, false, false);
            }
            engine.bindAttachments(attachmentsAll);
        });

        this._multiRenderTarget.onBeforeBindObservable.add(() => {
            this._syncRenderTargetDimensions();
        });

        this._resizeObserver = engine.onResizeObservable.add(() => {
            this._syncRenderTargetDimensions();
        });

        // Custom render function
        const renderSubMesh = (subMesh: SubMesh): void => {
            const renderingMesh = subMesh.getRenderingMesh();
            const effectiveMesh = subMesh.getEffectiveMesh();
            const scene = this._scene;
            const engine = scene.getEngine();
            const material = <any>subMesh.getMaterial();

            if (!material) {
                return;
            }

            effectiveMesh._internalAbstractMeshDataInfo._isActiveIntermediate = false;

            if (material._alphaTestDiscardsMesh(effectiveMesh)) {
                return;
            }

            // Velocity: the history of the eye being rendered (see _getVelocityHistory)
            const velocity = this._enableVelocity || this._enableVelocityLinear;
            const history = velocity ? this._getVelocityHistory(effectiveMesh, renderingMesh) : null;

            // Managing instances
            const batch = renderingMesh._getInstancesRenderList(subMesh._id, !!subMesh.getReplacementMesh());

            if (batch.mustReturn) {
                return;
            }

            const hardwareInstancedRendering = engine.getCaps().instancedArrays && (batch.visibleInstances[subMesh._id] !== null || renderingMesh.hasThinInstances);
            const world = effectiveMesh.getWorldMatrix();

            if (this.isReady(subMesh, hardwareInstancedRendering)) {
                const drawWrapper = subMesh._getDrawWrapper();

                if (!drawWrapper) {
                    return;
                }

                const effect = drawWrapper.effect!;

                engine.enableEffect(drawWrapper);
                if (!hardwareInstancedRendering) {
                    renderingMesh._bind(subMesh, effect, material.fillMode);
                }

                if (!this._useUbo) {
                    effect.setMatrix("viewProjection", scene.getTransformMatrix());
                    effect.setMatrix("view", scene.getViewMatrix());
                    this._scene.bindEyePosition(effect, "vEyePosition");
                } else {
                    BindSceneUniformBuffer(effect, this._scene.getSceneUniformBuffer());
                    this._scene.finalizeSceneUbo();
                }

                let sideOrientation: Nullable<number>;
                const instanceDataStorage = renderingMesh._instanceDataStorage;

                if (!instanceDataStorage.isFrozen && (material.backFaceCulling || material.sideOrientation !== null)) {
                    const mainDeterminant = effectiveMesh._getWorldMatrixDeterminant();
                    sideOrientation = material._getEffectiveOrientation(renderingMesh);

                    if (mainDeterminant < 0) {
                        sideOrientation = sideOrientation === Material.ClockWiseSideOrientation ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;
                    }
                } else {
                    sideOrientation = renderingMesh._effectiveSideOrientation;
                }

                material._preBind(drawWrapper, sideOrientation);

                // Alpha test
                if (material.needAlphaTestingForMesh(effectiveMesh)) {
                    const alphaTexture = material._getRedChannelAlphaTestTexture() ?? material.getAlphaTestTexture();
                    if (alphaTexture) {
                        effect.setTexture("diffuseSampler", alphaTexture);
                        effect.setMatrix("diffuseMatrix", alphaTexture.getTextureMatrix());
                        effect.setFloat("alphaCutOff", material.alphaCutOff ?? 0.4);
                        if (material._alphaTestsAllPassesAlike()) {
                            effect.setFloat("alphaTestFactor", material._getAlphaTestFactor());
                        }
                    }
                }

                // Bump
                if (
                    (material.bumpTexture || material.normalTexture || material.geometryNormalTexture) &&
                    scene.getEngine().getCaps().standardDerivatives &&
                    MaterialFlags.BumpTextureEnabled
                ) {
                    const texture = material.bumpTexture || material.normalTexture || material.geometryNormalTexture;
                    effect.setFloat3("vBumpInfos", texture.coordinatesIndex, 1.0 / texture.level, material.parallaxScaleBias);
                    effect.setMatrix("bumpMatrix", texture.getTextureMatrix());
                    effect.setTexture("bumpSampler", texture);
                    effect.setFloat2("vTangentSpaceParams", material.invertNormalMapX ? -1.0 : 1.0, material.invertNormalMapY ? -1.0 : 1.0);
                }

                // Reflectivity
                if (this._enableReflectivity) {
                    // for PBR materials: cf. https://doc.babylonjs.com/features/featuresDeepDive/materials/using/masterPBR
                    if (material.getClassName() === "PBRMetallicRoughnessMaterial") {
                        // if it is a PBR material in MetallicRoughness Mode:
                        if (material.metallicRoughnessTexture !== null) {
                            effect.setTexture("reflectivitySampler", material.metallicRoughnessTexture);
                            effect.setMatrix("reflectivityMatrix", material.metallicRoughnessTexture.getTextureMatrix());
                        }
                        if (material.metallic !== null) {
                            effect.setFloat("metallic", material.metallic);
                        }
                        if (material.roughness !== null) {
                            effect.setFloat("glossiness", 1.0 - material.roughness);
                        }
                        if (material.baseTexture !== null) {
                            effect.setTexture("albedoSampler", material.baseTexture);
                            effect.setMatrix("albedoMatrix", material.baseTexture.getTextureMatrix());
                        }
                        if (material.baseColor !== null) {
                            effect.setColor3("albedoColor", material.baseColor);
                        }
                    } else if (material.getClassName() === "PBRSpecularGlossinessMaterial") {
                        // if it is a PBR material in Specular/Glossiness Mode:
                        if (material.specularGlossinessTexture !== null) {
                            effect.setTexture("reflectivitySampler", material.specularGlossinessTexture);
                            effect.setMatrix("reflectivityMatrix", material.specularGlossinessTexture.getTextureMatrix());
                        } else {
                            if (material.specularColor !== null) {
                                effect.setColor3("reflectivityColor", material.specularColor);
                            }
                        }
                        if (material.glossiness !== null) {
                            effect.setFloat("glossiness", material.glossiness);
                        }
                    } else if (material.getClassName() === "PBRMaterial") {
                        // if it is the bigger PBRMaterial
                        if (material.metallicTexture !== null) {
                            effect.setTexture("reflectivitySampler", material.metallicTexture);
                            effect.setMatrix("reflectivityMatrix", material.metallicTexture.getTextureMatrix());
                        }
                        if (material.metallic !== null) {
                            effect.setFloat("metallic", material.metallic);
                        }

                        if (material.roughness !== null) {
                            effect.setFloat("glossiness", 1.0 - material.roughness);
                        }

                        if (material.roughness !== null || material.metallic !== null || material.metallicTexture !== null) {
                            // MetallicRoughness Model
                            if (material.albedoTexture !== null) {
                                effect.setTexture("albedoSampler", material.albedoTexture);
                                effect.setMatrix("albedoMatrix", material.albedoTexture.getTextureMatrix());
                            }
                            if (material.albedoColor !== null) {
                                effect.setColor3("albedoColor", material.albedoColor);
                            }
                        } else {
                            // SpecularGlossiness Model
                            if (material.reflectivityTexture !== null) {
                                effect.setTexture("reflectivitySampler", material.reflectivityTexture);
                                effect.setMatrix("reflectivityMatrix", material.reflectivityTexture.getTextureMatrix());
                                // As the effect has them: isReady can leave the micro-surface texture out of it
                                if (effect.defines.indexOf("#define MICROSURFACEAUTOMATIC") !== -1) {
                                    // The material derives its micro-surface from its reflectivity color times the texture's
                                    // color, scaled by the texture's level
                                    const reflectivityColor = material.reflectivityColor;
                                    const level = material.reflectivityTexture.level;
                                    effect.setFloat3("autoMicroSurfaceColorFactor", reflectivityColor.r * level, reflectivityColor.g * level, reflectivityColor.b * level);
                                }
                                if (effect.defines.indexOf("#define MICROSURFACEMAP") !== -1) {
                                    effect.setTexture("microSurfaceSampler", material.microSurfaceTexture);
                                    effect.setMatrix("microSurfaceMatrix", material.microSurfaceTexture.getTextureMatrix());
                                    effect.setFloat("microSurfaceLevel", material.microSurfaceTexture.level);
                                }
                            } else if (material.reflectivityColor !== null) {
                                effect.setColor3("reflectivityColor", material.reflectivityColor);
                            }
                            if (material.microSurface !== null) {
                                effect.setFloat("glossiness", material.microSurface);
                            }
                        }
                    } else if (material.getClassName() === "StandardMaterial") {
                        // if StandardMaterial:
                        if (material.specularTexture !== null) {
                            effect.setTexture("reflectivitySampler", material.specularTexture);
                            effect.setMatrix("reflectivityMatrix", material.specularTexture.getTextureMatrix());
                        }
                        if (material.specularColor !== null) {
                            effect.setColor3("reflectivityColor", material.specularColor);
                        }
                    } else if (material.getClassName() === "OpenPBRMaterial") {
                        // if it is a OpenPBR material:
                        const openpbrMaterial = material as OpenPBRMaterial;
                        if (openpbrMaterial._useRoughnessFromMetallicTextureGreen && openpbrMaterial.baseMetalnessTexture) {
                            effect.setTexture("reflectivitySampler", openpbrMaterial.baseMetalnessTexture);
                            effect.setMatrix("reflectivityMatrix", openpbrMaterial.baseMetalnessTexture.getTextureMatrix());
                        } else if (openpbrMaterial.baseMetalnessTexture) {
                            effect.setTexture("metallicSampler", openpbrMaterial.baseMetalnessTexture);
                            effect.setMatrix("metallicMatrix", openpbrMaterial.baseMetalnessTexture.getTextureMatrix());
                        } else if (openpbrMaterial.specularRoughnessTexture) {
                            effect.setTexture("roughnessSampler", openpbrMaterial.specularRoughnessTexture);
                            effect.setMatrix("roughnessMatrix", openpbrMaterial.specularRoughnessTexture.getTextureMatrix());
                        }
                        effect.setFloat("metallic", openpbrMaterial.baseMetalness);
                        effect.setFloat("glossiness", 1.0 - openpbrMaterial.specularRoughness);
                        if (openpbrMaterial.baseColorTexture !== null) {
                            effect.setTexture("albedoSampler", openpbrMaterial.baseColorTexture);
                            effect.setMatrix("albedoMatrix", openpbrMaterial.baseColorTexture.getTextureMatrix());
                        }
                        if (openpbrMaterial.baseColor !== null) {
                            effect.setColor3("albedoColor", openpbrMaterial.baseColor);
                        }
                    }
                }

                // IBL binding for irradiance
                if (this._enableIrradiance && scene.environmentTexture) {
                    const reflectionTexture = scene.environmentTexture;

                    const iblShadowsPipeline = scene.postProcessRenderPipelineManager.supportedPipelines.find((p) => p.getClassName() === "IBLShadowsRenderPipeline");
                    if (iblShadowsPipeline) {
                        const pipeline = iblShadowsPipeline as IblShadowsRenderPipeline;
                        const shadowTexture = pipeline._getAccumulatedTexture();
                        if (shadowTexture) {
                            effect.setTexture("iblShadowSampler", shadowTexture);
                            effect.setFloat2("shadowTextureSize", shadowTexture.getSize().width, shadowTexture.getSize().height);
                        }
                    }

                    // Bind reflection matrix
                    effect.setMatrix("reflectionMatrix", reflectionTexture.getReflectionTextureMatrix());

                    // Bind reflection info (intensity and other parameters)
                    effect.setFloat2("vReflectionInfos", reflectionTexture.level * scene.iblIntensity, 0.0);

                    // Bind reflection sampler
                    effect.setTexture("reflectionSampler", reflectionTexture);

                    // Bind irradiance sampler if available
                    if (reflectionTexture.irradianceTexture) {
                        effect.setTexture("irradianceSampler", reflectionTexture.irradianceTexture);
                        if (reflectionTexture.irradianceTexture._dominantDirection) {
                            effect.setVector3("vReflectionDominantDirection", reflectionTexture.irradianceTexture._dominantDirection);
                        }
                    }

                    // Bind spherical harmonics uniforms if available
                    if (reflectionTexture.sphericalPolynomial) {
                        const polynomials = reflectionTexture.sphericalPolynomial;
                        if (polynomials.preScaledHarmonics) {
                            const harmonics = polynomials.preScaledHarmonics;
                            effect.setVector3("vSphericalL00", harmonics.l00);
                            effect.setVector3("vSphericalL1_1", harmonics.l1_1);
                            effect.setVector3("vSphericalL10", harmonics.l10);
                            effect.setVector3("vSphericalL11", harmonics.l11);
                            effect.setVector3("vSphericalL2_2", harmonics.l2_2);
                            effect.setVector3("vSphericalL2_1", harmonics.l2_1);
                            effect.setVector3("vSphericalL20", harmonics.l20);
                            effect.setVector3("vSphericalL21", harmonics.l21);
                            effect.setVector3("vSphericalL22", harmonics.l22);
                        } else {
                            effect.setFloat3("vSphericalX", polynomials.x.x, polynomials.x.y, polynomials.x.z);
                            effect.setFloat3("vSphericalY", polynomials.y.x, polynomials.y.y, polynomials.y.z);
                            effect.setFloat3("vSphericalZ", polynomials.z.x, polynomials.z.y, polynomials.z.z);
                            effect.setFloat3("vSphericalXX_ZZ", polynomials.xx.x - polynomials.zz.x, polynomials.xx.y - polynomials.zz.y, polynomials.xx.z - polynomials.zz.z);
                            effect.setFloat3("vSphericalYY_ZZ", polynomials.yy.x - polynomials.zz.x, polynomials.yy.y - polynomials.zz.y, polynomials.yy.z - polynomials.zz.z);
                            effect.setFloat3("vSphericalZZ", polynomials.zz.x, polynomials.zz.y, polynomials.zz.z);
                            effect.setFloat3("vSphericalXY", polynomials.xy.x, polynomials.xy.y, polynomials.xy.z);
                            effect.setFloat3("vSphericalYZ", polynomials.yz.x, polynomials.yz.y, polynomials.yz.z);
                            effect.setFloat3("vSphericalZX", polynomials.zx.x, polynomials.zx.y, polynomials.zx.z);
                        }
                    }

                    if (this.generateIrradianceWithScatterMask && material.getClassName() === "OpenPBRMaterial") {
                        const openpbrMaterial = material as OpenPBRMaterial;
                        effect.setFloat("vSubsurfaceWeight", openpbrMaterial.subsurfaceWeight);
                        if (openpbrMaterial.subsurfaceWeightTexture) {
                            effect.setTexture("subsurfaceWeightSampler", openpbrMaterial.subsurfaceWeightTexture);
                            effect.setMatrix("subsurfaceWeightMatrix", openpbrMaterial.subsurfaceWeightTexture.getTextureMatrix());
                        }
                        effect.setFloat("vTransmissionWeight", openpbrMaterial.transmissionWeight);
                        if (openpbrMaterial.transmissionWeightTexture) {
                            effect.setTexture("transmissionWeightSampler", openpbrMaterial.transmissionWeightTexture);
                            effect.setMatrix("transmissionWeightMatrix", openpbrMaterial.transmissionWeightTexture.getTextureMatrix());
                        }
                        effect.setFloat("vTransmissionScatterAnisotropy", openpbrMaterial.transmissionScatterAnisotropy);
                        effect.setFloat("vSubsurfaceScatterAnisotropy", openpbrMaterial.subsurfaceScatterAnisotropy);
                    }
                }

                // Clip plane
                BindClipPlane(effect, material, this._scene);

                const bakedVertexAnimationManager = subMesh.getMesh().bakedVertexAnimationManager;
                if (bakedVertexAnimationManager?.isEnabled) {
                    bakedVertexAnimationManager.bind(effect, hardwareInstancedRendering);
                } else if (renderingMesh.useBones && renderingMesh.computeBonesUsingShaders && renderingMesh.skeleton) {
                    const skeleton = renderingMesh.skeleton;

                    if (skeleton.isUsingTextureForMatrices && effect.getUniformIndex("boneTextureInfo") > -1) {
                        const boneTexture = skeleton.getTransformMatrixTexture(renderingMesh);
                        effect.setTexture("boneSampler", boneTexture);
                        effect.setFloat2("boneTextureInfo", skeleton._textureWidth, skeleton._textureHeight);
                    } else {
                        effect.setMatrices("mBones", renderingMesh.skeleton.getTransformMatrices(renderingMesh));
                    }

                    if (history) {
                        effect.setMatrices("mPreviousBones", this._velocityEye > 0 ? history.bones! : this._previousBonesTransformationMatrices[renderingMesh.uniqueId]);
                    }
                }

                // Morph targets
                BindMorphTargetParameters(renderingMesh, effect);
                if (renderingMesh.morphTargetManager && renderingMesh.morphTargetManager.isUsingTextureForTargets) {
                    renderingMesh.morphTargetManager._bind(effect);
                }

                // Velocity
                if (history) {
                    effect.setMatrix("previousWorld", history.world);
                    effect.setMatrix("previousViewProjection", history.viewProjection);
                }

                if (this._enableObjectId) {
                    let objectId = renderingMesh.uniqueId;
                    if (this.objectIdProvider) {
                        objectId = _GetGeometryRenderingObjectId(renderingMesh, this.objectIdProvider);
                    } else if (objectId > 0xffffff) {
                        throw new Error(`Invalid geometry object ID ${objectId} for mesh "${renderingMesh.name}". Object IDs must be integers between 0 and 0xFFFFFF.`);
                    }
                    effect.setFloat("objectId", objectId);
                }

                if (this._enableMeshBlendTag) {
                    const meshBlendTag = this.meshBlendTagProvider ? _GetGeometryRenderingMeshBlendTag(renderingMesh, this.meshBlendTagProvider) : renderingMesh.meshBlendingTag;
                    effect.setInt("meshBlendTag", meshBlendTag);
                }

                if (hardwareInstancedRendering && renderingMesh.hasThinInstances) {
                    effect.setMatrix("world", world);
                }

                // Draw
                renderingMesh._processRendering(effectiveMesh, subMesh, effect, material.fillMode, batch, hardwareInstancedRendering, (isInstance, w) => {
                    if (!isInstance) {
                        effect.setMatrix("world", w);
                    }
                });
            }

            // Velocity: the eye being rendered keeps its matrices for its next frame, in place (no allocation)
            if (history) {
                history.world.copyFrom(world);
                history.viewProjection.copyFrom(this._scene.getTransformMatrix());
                if (renderingMesh.skeleton) {
                    this._copyBonesTransformationMatrices(
                        renderingMesh.skeleton.getTransformMatrices(renderingMesh),
                        this._velocityEye > 0 ? history.bones! : this._previousBonesTransformationMatrices[effectiveMesh.uniqueId]
                    );
                }
            }
        };

        this._multiRenderTarget.customIsReadyFunction = (mesh: AbstractMesh, refreshRate: number, preWarm?: boolean) => {
            if ((preWarm || refreshRate === 0) && mesh.subMeshes) {
                for (let i = 0; i < mesh.subMeshes.length; ++i) {
                    const subMesh = mesh.subMeshes[i];
                    const material = subMesh.getMaterial();
                    const renderingMesh = subMesh.getRenderingMesh();

                    if (!material) {
                        continue;
                    }

                    const batch = renderingMesh._getInstancesRenderList(subMesh._id, !!subMesh.getReplacementMesh());
                    const hardwareInstancedRendering = engine.getCaps().instancedArrays && (batch.visibleInstances[subMesh._id] !== null || renderingMesh.hasThinInstances);

                    if (!this.isReady(subMesh, hardwareInstancedRendering)) {
                        return false;
                    }
                }
            }

            return true;
        };

        this._multiRenderTarget.customRenderFunction = (
            opaqueSubMeshes: SmartArray<SubMesh>,
            alphaTestSubMeshes: SmartArray<SubMesh>,
            transparentSubMeshes: SmartArray<SubMesh>,
            depthOnlySubMeshes: SmartArray<SubMesh>
        ): void => {
            let index;

            // the eye whose view renders (the geometry buffer renders the view of each eye of a rig): it reads and writes its own velocity history
            this._velocityEye = this._enableVelocity || this._enableVelocityLinear ? GetEyeIndex(this._scene.activeCamera) : 0;

            if (this._linkedWithPrePass) {
                if (!this._prePassRenderer.enabled) {
                    return;
                }
                this._scene.getEngine().bindAttachments(this._attachmentsFromPrePass);
            }

            if (depthOnlySubMeshes.length) {
                engine.setColorWrite(false);
                for (index = 0; index < depthOnlySubMeshes.length; index++) {
                    renderSubMesh(depthOnlySubMeshes.data[index]);
                }
                engine.setColorWrite(true);
            }

            for (index = 0; index < opaqueSubMeshes.length; index++) {
                renderSubMesh(opaqueSubMeshes.data[index]);
            }

            engine.setDepthWrite(false);
            for (index = 0; index < alphaTestSubMeshes.length; index++) {
                renderSubMesh(alphaTestSubMeshes.data[index]);
            }

            if (this.renderTransparentMeshes) {
                for (index = 0; index < transparentSubMeshes.length; index++) {
                    renderSubMesh(transparentSubMeshes.data[index]);
                }
            }
            engine.setDepthWrite(true);
        };
    }

    private _syncRenderTargetDimensions(): void {
        if (!this._multiRenderTarget || !this._multiRenderTarget.renderTarget || this._linkedWithPrePass || typeof this._ratioOrDimensions === "object") {
            return;
        }

        this._getRenderTargetDimensions(TempDimensions);
        const width = TempDimensions.width;
        const height = TempDimensions.height;
        if (this._multiRenderTarget.getRenderWidth() !== width || this._multiRenderTarget.getRenderHeight() !== height) {
            this._multiRenderTarget.resize({ width, height });
        }
    }

    private _getRenderTargetDimensions(result: { width: number; height: number } = { width: 0, height: 0 }): { width: number; height: number } {
        if (typeof this._ratioOrDimensions === "object") {
            result.width = Math.max(1, Math.floor(this._ratioOrDimensions.width));
            result.height = Math.max(1, Math.floor(this._ratioOrDimensions.height));
            return result;
        }

        const engine = this._scene.getEngine();
        const activeCamera = this._scene.activeCamera;
        const outputTarget = activeCamera?.outputRenderTarget ?? activeCamera?.rigCameras?.[0]?.outputRenderTarget;
        const baseWidth = outputTarget ? outputTarget.getRenderWidth() : engine.getRenderWidth(true);
        const baseHeight = outputTarget ? outputTarget.getRenderHeight() : engine.getRenderHeight(true);
        result.width = Math.max(1, Math.floor(baseWidth * this._ratioOrDimensions));
        result.height = Math.max(1, Math.floor(baseHeight * this._ratioOrDimensions));
        return result;
    }

    // Gets the velocity history of a mesh for the eye being rendered (_velocityEye), created the first time the eye renders the mesh: the
    // matrices of the mesh and the view-projection of the eye when the eye last rendered it. The first eye (and a single view) uses the history
    // of the mesh itself; each other eye has its own, so that no eye reads the matrices of the other eye as its previous ones.
    private _getVelocityHistory(effectiveMesh: AbstractMesh, renderingMesh: AbstractMesh): ISavedTransformationMatrix {
        const transformMatrix = this._scene.getTransformMatrix();
        const worldMatrix = effectiveMesh.getWorldMatrix();
        const eye = this._velocityEye;
        let history = this._previousTransformationMatrices[effectiveMesh.uniqueId];
        if (!history) {
            history = this._previousTransformationMatrices[effectiveMesh.uniqueId] = {
                world: worldMatrix.clone(),
                viewProjection: transformMatrix.clone(),
                _eye0Uninitialized: eye > 0 ? true : undefined,
            };
            if (eye === 0 && renderingMesh.skeleton) {
                const bonesTransformations = renderingMesh.skeleton.getTransformMatrices(renderingMesh);
                this._previousBonesTransformationMatrices[renderingMesh.uniqueId] = this._copyBonesTransformationMatrices(
                    bonesTransformations,
                    new Float32Array(bonesTransformations.length)
                );
            }
        }
        if (eye === 0) {
            if (history._eye0Uninitialized) {
                history.world.copyFrom(worldMatrix);
                history.viewProjection.copyFrom(transformMatrix);
                if (renderingMesh.skeleton) {
                    const bonesTransformations = renderingMesh.skeleton.getTransformMatrices(renderingMesh);
                    const previousBones = this._previousBonesTransformationMatrices[renderingMesh.uniqueId];
                    this._previousBonesTransformationMatrices[renderingMesh.uniqueId] = this._copyBonesTransformationMatrices(
                        bonesTransformations,
                        previousBones && previousBones.length === bonesTransformations.length ? previousBones : new Float32Array(bonesTransformations.length)
                    );
                }
                history._eye0Uninitialized = false;
            }
            return history;
        }
        const eyes = (history.eyes ??= []);
        let eyeHistory = eyes[eye - 1];
        if (!eyeHistory) {
            eyeHistory = eyes[eye - 1] = { world: worldMatrix.clone(), viewProjection: transformMatrix.clone() };
        }
        if (renderingMesh.skeleton && !eyeHistory.bones) {
            const bonesTransformations = renderingMesh.skeleton.getTransformMatrices(renderingMesh);
            eyeHistory.bones = this._copyBonesTransformationMatrices(bonesTransformations, new Float32Array(bonesTransformations.length));
        }
        return eyeHistory;
    }

    // Copies the bones transformation matrices into the target array and returns the target's reference
    private _copyBonesTransformationMatrices(source: Float32Array, target: Float32Array): Float32Array {
        for (let i = 0; i < source.length; i++) {
            target[i] = source[i];
        }

        return target;
    }
}

// The UV sets of a mesh, by the coordinates index of a texture
const UVKinds = [VertexBuffer.UVKind, VertexBuffer.UV2Kind, VertexBuffer.UV3Kind, VertexBuffer.UV4Kind, VertexBuffer.UV5Kind, VertexBuffer.UV6Kind];

/**
 * Tells whether a texture is on one of the first count UV sets, and the mesh has that set.
 * @param texture the texture, if any
 * @param mesh the mesh rendered
 * @param count the number of UV sets the texture can be on
 * @returns whether the texture has its coordinates
 */
function HasUVSet(texture: Nullable<BaseTexture>, mesh: AbstractMesh, count: number): boolean {
    return !!texture && texture.coordinatesIndex < count && mesh.isVerticesDataPresent(UVKinds[texture.coordinatesIndex]);
}

/**
 * Tells whether a WebGPU engine can draw with attributes within its vertex buffers, as its render pipelines group the attributes
 * into them.
 * @param engine the engine
 * @param attribs the attributes, the mesh's then the instances'
 * @param mesh the mesh rendered, which has the vertex buffers of its attributes
 * @param meshAttributeCount the number of the mesh's attributes, at the start of attribs
 * @param instanceVertexBufferCount the number of vertex buffers of the instances' attributes, which follow
 * @returns whether the attributes fit within the engine's vertex buffers
 */
function FitsWithinVertexBuffers(engine: WebGPUEngine, attribs: string[], mesh: Mesh, meshAttributeCount: number, instanceVertexBufferCount: number): boolean {
    const limits = engine.currentLimits;
    // The instanced buffers registered on the mesh replace its own buffers of those kinds when it is bound, as buffers of their own,
    // which the instances may not have allocated yet.
    const instancedBufferStrides = mesh.hasThinInstances ? undefined : mesh._userInstancedBuffersStorage?.strides;
    const vertexBuffers = ScratchVertexBuffers;
    for (let index = 0; index < meshAttributeCount; index++) {
        const kind = attribs[index];
        vertexBuffers.push(instancedBufferStrides?.[kind] !== undefined ? null : mesh.getVertexBuffer(kind, true));
    }
    const vertexBufferCount = _GetVertexBufferCount(vertexBuffers, limits.maxVertexBufferArrayStride);
    // Emptied so the scratch array doesn't keep the mesh's vertex buffers alive.
    vertexBuffers.length = 0;
    return vertexBufferCount + instanceVertexBufferCount <= limits.maxVertexBuffers;
}

/**
 * Adds an attribute of the mesh where the engine can draw with it: at a preferred index or, on WebGPU, after the mesh's other
 * attributes. There, an attribute between two that its render pipelines read with one vertex buffer splits that buffer in two,
 * which it can't do after them.
 * @param engine the engine
 * @param attribs the attributes, the mesh's then the instances'
 * @param kind the kind of the attribute
 * @param preferredIndex where the attribute goes preferably, among the mesh's attributes
 * @param mesh the mesh rendered, which has the vertex buffers of its attributes
 * @param meshAttributeCount the number of the mesh's other attributes, at the start of attribs
 * @param instanceVertexBufferCount the number of vertex buffers of the instances' attributes, which follow
 * @returns where the attribute was added, or -1 if the engine can draw with it in neither place and it was left out
 */
function AddMeshAttribute(
    engine: AbstractEngine,
    attribs: string[],
    kind: string,
    preferredIndex: number,
    mesh: Mesh,
    meshAttributeCount: number,
    instanceVertexBufferCount: number
): number {
    // It is one attribute more wherever it goes, so when that is too many, it is left out without changing the list.
    if (attribs.length + 1 > engine.getCaps().maxVertexAttribs) {
        return -1;
    }
    attribs.splice(preferredIndex, 0, kind);
    // Only WebGPU limits the vertex buffers, which the order of the attributes can change.
    if (!engine.isWebGPU || FitsWithinVertexBuffers(engine as WebGPUEngine, attribs, mesh, meshAttributeCount + 1, instanceVertexBufferCount)) {
        return preferredIndex;
    }
    attribs.splice(preferredIndex, 1);
    if (preferredIndex !== meshAttributeCount) {
        attribs.splice(meshAttributeCount, 0, kind);
        if (FitsWithinVertexBuffers(engine as WebGPUEngine, attribs, mesh, meshAttributeCount + 1, instanceVertexBufferCount)) {
            return meshAttributeCount;
        }
        attribs.splice(meshAttributeCount, 1);
    }
    return -1;
}

// The vertex buffers FitsWithinVertexBuffers counts, shared rather than allocated on each readiness check
const ScratchVertexBuffers: Nullable<VertexBuffer>[] = [];

// The results of GeometryBufferRenderer._getMicroSurfaceSources, shared rather than allocated on each call
const NoMicroSurfaceSources = { automatic: false, map: false };
const MicroSurfaceSources = [NoMicroSurfaceSources, { automatic: true, map: false }, { automatic: false, map: true }, { automatic: true, map: true }];

let _Registered = false;
/**
 * Register side effects for geometryBufferRenderer.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterGeometryBufferRenderer(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    PrepareUniformsAndSamplersForIBL(Uniforms, Samplers, true);

    AddClipPlaneUniforms(Uniforms);
}
