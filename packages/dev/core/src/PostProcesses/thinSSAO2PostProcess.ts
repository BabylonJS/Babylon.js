import { type Nullable, type Scene, type EffectWrapperCreationOptions, type Effect } from "core/index";
import { Constants } from "core/Engines/constants";
import { EffectWrapper } from "core/Materials/effectRenderer.pure";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Matrix, Vector2, Vector3 } from "core/Maths/math.vector.pure";
import { Camera } from "core/Cameras/camera.pure";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { RandomRange } from "core/Maths/math.scalar.functions";
import { Texture } from "core/Materials/Textures/texture.pure";

/**
 * @internal
 */
export class ThinSSAO2PostProcess extends EffectWrapper {
    private static readonly ORTHO_DEPTH_PROJECTION = [1, 0, 0, 0, 1, 0, 0, 0, 1];

    private static readonly PERSPECTIVE_DEPTH_PROJECTION = [0, 0, 0, 0, 0, 0, 1, 1, 1];

    public static readonly FragmentUrl = "ssao2";

    public static readonly Uniforms = [
        "sampleSphere",
        "samplesFactor",
        "randTextureTiles",
        "totalStrength",
        "radius",
        "base",
        "range",
        "projection",
        "near",
        "texelSize",
        "inverseProjection",
        "viewport",
        "maxZ",
        "minZAspect",
        "depthProjection",
        "normalWorldToView",
    ];

    public static readonly Samplers = ["randomSampler", "depthSampler", "normalSampler"];

    protected override _gatherImports(useWebGPU: boolean, list: Promise<any>[]) {
        if (useWebGPU) {
            this._webGPUReady = true;
            list.push(import("../ShadersWGSL/ssao2.fragment"));
        } else {
            list.push(import("../Shaders/ssao2.fragment"));
        }
    }

    public camera: Nullable<Camera> = null;

    private _textureWidth = 0;

    public get textureWidth() {
        return this._textureWidth;
    }

    public set textureWidth(width: number) {
        if (this._textureWidth === width) {
            return;
        }
        this._textureWidth = width;
    }

    private _textureHeight = 0;

    public get textureHeight() {
        return this._textureHeight;
    }

    public set textureHeight(height: number) {
        if (this._textureHeight === height) {
            return;
        }
        this._textureHeight = height;
    }

    private _samples: number = 8;

    public set samples(n: number) {
        this._samples = n;
        this.updateEffect();
        this._sampleSphere = this._generateHemisphere();
    }
    public get samples(): number {
        return this._samples;
    }

    public totalStrength: number = 1.0;

    public radius: number = 2.0;

    public maxZ: number = 100.0;

    public minZAspect: number = 0.2;

    public base: number = 0;

    private _epsilon: number = 0.02;

    private _normalsInWorldSpace = false;

    public set normalsInWorldSpace(value: boolean) {
        if (this._normalsInWorldSpace === value) {
            return;
        }
        this._normalsInWorldSpace = value;
        this.updateEffect();
    }

    public get normalsInWorldSpace(): boolean {
        return this._normalsInWorldSpace;
    }

    public set epsilon(n: number) {
        this._epsilon = n;
        this.updateEffect();
    }
    public get epsilon(): number {
        return this._epsilon;
    }

    private _isEffectOrthographic = false;

    // One reference per camera projection mode (perspective, orthographic), so that switching between a perspective and an
    // orthographic camera reuses the effect already compiled for the other mode instead of releasing it on each switch.
    // No initializer: the base constructor already calls updateEffect().
    private _cameraModeEffects?: [Nullable<Effect>, Nullable<Effect>];

    public override updateEffect() {
        this._isEffectOrthographic = this._isCameraOrthographic();
        super.updateEffect(this._getDefinesForSSAO());
        this._keepEffectForCameraMode();
    }

    private _keepEffectForCameraMode() {
        const effect = this._drawWrapper.effect;
        const index = this._isEffectOrthographic ? 1 : 0;
        this._cameraModeEffects ??= [null, null];
        const keptEffect = this._cameraModeEffects[index];
        if (keptEffect === effect) {
            return;
        }
        if (effect) {
            effect._refCount++;
        }
        this._cameraModeEffects[index] = effect;
        keptEffect?.dispose();
    }

    private _releaseCameraModeEffects() {
        this._cameraModeEffects?.[0]?.dispose();
        this._cameraModeEffects?.[1]?.dispose();
        this._cameraModeEffects = undefined;
    }

    /**
     * Rebuilds the effect if the camera's projection mode differs from the one the current effect was built for.
     * Does nothing without a camera.
     */
    public updateEffectForCameraMode() {
        if (this.camera && this._isEffectOrthographic !== this._isCameraOrthographic()) {
            this.updateEffect();
        }
    }

    private _scene: Scene;
    private _randomTexture: Texture;
    private _sampleSphere: number[];
    private readonly _normalWorldToViewMatrix = new Matrix();
    private readonly _normalWorldToView = new Float32Array(9);
    private readonly _inverseProjection = new Matrix();

    constructor(name: string, scene: Scene, options?: EffectWrapperCreationOptions) {
        super({
            ...options,
            name,
            engine: scene.getEngine(),
            useShaderStore: true,
            useAsPostProcess: true,
            fragmentShader: ThinSSAO2PostProcess.FragmentUrl,
            uniforms: ThinSSAO2PostProcess.Uniforms,
            samplers: ThinSSAO2PostProcess.Samplers,
            defines: `#define SSAO\n#define SAMPLES 8\n#define EPSILON 0.0001`,
            shaderLanguage: scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
        });

        this._scene = scene;

        this._createRandomTexture();

        this.updateEffect();
        this._sampleSphere = this._generateHemisphere();
    }

    public override bind(noDefaultBindings = false) {
        super.bind(noDefaultBindings);

        const effect = this._drawWrapper.effect!;

        const camera = this.camera;
        if (!camera) {
            return;
        }

        const projectionMatrix = camera.getProjectionMatrix();

        effect.setArray3("sampleSphere", this._sampleSphere);
        effect.setFloat("randTextureTiles", 32.0);
        effect.setFloat("samplesFactor", 1 / this.samples);
        effect.setFloat("totalStrength", this.totalStrength);
        effect.setFloat2("texelSize", 1 / this.textureWidth, 1 / this.textureHeight);
        effect.setFloat("radius", this.radius);
        effect.setFloat("maxZ", this.maxZ);
        effect.setFloat("minZAspect", this.minZAspect);
        effect.setFloat("base", this.base);
        effect.setFloat("near", camera.minZ);
        if (camera.mode === Camera.PERSPECTIVE_CAMERA) {
            effect.setMatrix3x3("depthProjection", ThinSSAO2PostProcess.PERSPECTIVE_DEPTH_PROJECTION);
            // The view rays of the pixels are unprojected with the inverse of the projection the samples are projected with, rather than built
            // from the field of view and the aspect ratio: they are also right for off-axis (asymmetric) projections, like the ones of the eyes
            // of XR headsets, and for tilted projection planes
            projectionMatrix.invertToRef(this._inverseProjection);
            effect.setMatrix("inverseProjection", this._inverseProjection);
        } else {
            const halfWidth = this._scene.getEngine().getRenderWidth() / 2.0;
            const halfHeight = this._scene.getEngine().getRenderHeight() / 2.0;
            const orthoLeft = camera.orthoLeft ?? -halfWidth;
            const orthoRight = camera.orthoRight ?? halfWidth;
            const orthoBottom = camera.orthoBottom ?? -halfHeight;
            const orthoTop = camera.orthoTop ?? halfHeight;
            effect.setMatrix3x3("depthProjection", ThinSSAO2PostProcess.ORTHO_DEPTH_PROJECTION);
            effect.setFloat4("viewport", orthoLeft, orthoRight, orthoBottom, orthoTop);
        }
        effect.setMatrix("projection", projectionMatrix);
        if (this._normalsInWorldSpace) {
            camera.getViewMatrix().toNormalMatrix(this._normalWorldToViewMatrix);
            const viewMatrix = this._normalWorldToViewMatrix.m;
            const normalWorldToView = this._normalWorldToView;
            normalWorldToView[0] = viewMatrix[0];
            normalWorldToView[1] = viewMatrix[1];
            normalWorldToView[2] = viewMatrix[2];
            normalWorldToView[3] = viewMatrix[4];
            normalWorldToView[4] = viewMatrix[5];
            normalWorldToView[5] = viewMatrix[6];
            normalWorldToView[6] = viewMatrix[8];
            normalWorldToView[7] = viewMatrix[9];
            normalWorldToView[8] = viewMatrix[10];
            effect.setMatrix3x3("normalWorldToView", normalWorldToView);
        }

        effect.setTexture("randomSampler", this._randomTexture);
    }

    public override dispose() {
        this._randomTexture.dispose();
        this._releaseCameraModeEffects();

        super.dispose();
    }

    private _createRandomTexture(): void {
        const size = 128;

        const data = new Uint8Array(size * size * 4);
        const randVector = Vector2.Zero();
        for (let index = 0; index < data.length;) {
            randVector.set(RandomRange(0, 1), RandomRange(0, 1)).normalize().scaleInPlace(255);
            data[index++] = Math.floor(randVector.x);
            data[index++] = Math.floor(randVector.y);
            data[index++] = 0;
            data[index++] = 255;
        }

        const texture = RawTexture.CreateRGBATexture(data, size, size, this._scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
        texture.name = "SSAORandomTexture";
        texture.wrapU = Texture.WRAP_ADDRESSMODE;
        texture.wrapV = Texture.WRAP_ADDRESSMODE;
        this._randomTexture = texture;
    }

    private _bits = new Uint32Array(1);

    //Van der Corput radical inverse
    private _radicalInverseVdC(i: number) {
        this._bits[0] = i;
        this._bits[0] = ((this._bits[0] << 16) | (this._bits[0] >> 16)) >>> 0;
        this._bits[0] = ((this._bits[0] & 0x55555555) << 1) | (((this._bits[0] & 0xaaaaaaaa) >>> 1) >>> 0);
        this._bits[0] = ((this._bits[0] & 0x33333333) << 2) | (((this._bits[0] & 0xcccccccc) >>> 2) >>> 0);
        this._bits[0] = ((this._bits[0] & 0x0f0f0f0f) << 4) | (((this._bits[0] & 0xf0f0f0f0) >>> 4) >>> 0);
        this._bits[0] = ((this._bits[0] & 0x00ff00ff) << 8) | (((this._bits[0] & 0xff00ff00) >>> 8) >>> 0);
        return this._bits[0] * 2.3283064365386963e-10; // / 0x100000000 or / 4294967296
    }

    private _hammersley(i: number, n: number) {
        return [i / n, this._radicalInverseVdC(i)];
    }

    private _hemisphereSampleUniform(u: number, v: number): Vector3 {
        const phi = v * 2.0 * Math.PI;
        // rejecting samples that are close to tangent plane to avoid z-fighting artifacts
        const cosTheta = 1.0 - u * 0.85;
        const sinTheta = Math.sqrt(1.0 - cosTheta * cosTheta);
        return new Vector3(Math.cos(phi) * sinTheta, Math.sin(phi) * sinTheta, cosTheta);
    }

    private _generateHemisphere(): number[] {
        const numSamples = this.samples;
        const result = [];
        let vector;

        let i = 0;
        while (i < numSamples) {
            if (numSamples < 16) {
                vector = this._hemisphereSampleUniform(Math.random(), Math.random());
            } else {
                const rand = this._hammersley(i, numSamples);
                vector = this._hemisphereSampleUniform(rand[0], rand[1]);
            }

            result.push(vector.x, vector.y, vector.z);
            i++;
        }

        return result;
    }

    private _isCameraOrthographic() {
        return this.camera?.mode === Camera.ORTHOGRAPHIC_CAMERA;
    }

    private _getDefinesForSSAO() {
        const epsilon = this._epsilon ?? 0.02;
        const samples = this._samples ?? 8;

        let defines = `#define SSAO\n#define SAMPLES ${samples}\n#define EPSILON ${epsilon.toFixed(4)}`;

        if (this._isCameraOrthographic()) {
            defines += `\n#define ORTHOGRAPHIC_CAMERA`;
        }
        if (this._normalsInWorldSpace) {
            defines += `\n#define NORMAL_WORLDSPACE`;
        }

        return defines;
    }
}
