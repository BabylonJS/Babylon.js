import { type Nullable } from "../types";

// The defines a light adds for itself, with its index at the end (PrepareDefinesForLight and the shadow generators)
const RegexLightDefine =
    /^((AREA|CLUST|DIR|HEMI|POINT|SPOT)?LIGHT|LIGHTMAP(EXCLUDED|NOSPECULAR)|LIGHT_FALLOFF_(GLTF|PHYSICAL|STANDARD)|(IES|PROJECTED)LIGHTTEXTURE|RECTAREALIGHTEMISSIONTEXTURE|SHADOW[A-Z_]*)\d+$/;

// A string value with a line break brings text of its own into the defines
const IsOwnText = (value: any) => typeof value === "string" && value.indexOf("\n") !== -1;

// The line a define writes: its value after it if it is a number or a string, else nothing if it is off
const DefineText = (prop: string, value: any) =>
    typeof value === "number" || typeof value === "string" ? "#define " + prop + " " + value + "\n" : value ? "#define " + prop + "\n" : "";

// Which keys are a light's define, and those keys' indices in name order: they depend on the key list only
interface ILightKeys {
    isLight: boolean[];
    order: number[];
}

// What every key list without a light's define shares
const NoLightKeys: ILightKeys = { isLight: [], order: [] };

// What toString works with, kept for the next call: the segment of each light's define, by key index, and for each segment the text of its lights and of
// its other defines
const SegmentOfLight: number[] = [];
const LightTexts: string[] = [];
const OtherTexts: string[] = [];

/**
 * Packed per-draw boolean flags cached on {@link MaterialDefines._drawBindFlags} once defines are processed,
 * avoiding repeated dictionary-mode property lookups in `bindForSubMesh` / `BindLights` / `BindLogDepth` / `BindIBLSamplers`.
 * @internal
 */
export const enum MaterialDrawBindFlags {
    Initialized = 1 << 0,
    ObjectSpaceNormalMap = 1 << 1,
    BentNormal = 1 << 2,
    EnvironmentBrdf = 1 << 3,
    Reflectance = 1 << 4,
    PrePass = 1 << 5,
    ClustLightBatch = 1 << 6,
    HasMorphInfluencers = 1 << 7,
    BakedVertexAnimationTexture = 1 << 8,
    Instances = 1 << 9,
    LogarithmicDepth = 1 << 10,
    SpecularTerm = 1 << 11,
    LodBasedMicrosurface = 1 << 12,
    Multiview = 1 << 13,
    ReflectionMapEyeLayers = 1 << 14,
    UseIrradianceMap = 1 << 15,
    AlphaTest = 1 << 16,
    Fresnel = 1 << 17,
}

/**
 * Manages the defines for the Material
 */
export class MaterialDefines {
    /** Defines if the vertex output should be invariant */
    public VERTEXOUTPUT_INVARIANT = false;

    /**
     * Packed {@link MaterialDrawBindFlags} bitmask populated lazily after {@link markAsProcessed}; 0 when unpopulated.
     * Declared on the base class before external properties so it stays at a fixed inline property offset across subclasses.
     * @internal
     */
    public _drawBindFlags = 0;

    /** @internal */
    protected _keys: string[] = [];
    // kept until the key list changes
    private _lightKeys: Nullable<ILightKeys> = null;
    private _isDirty = true;
    /** @internal */
    public _renderId: number;

    /** @internal */
    public _areLightsDirty = true;
    /** @internal */
    public _areLightsDisposed = false;
    /** @internal */
    public _areAttributesDirty = true;
    /** @internal */
    public _areTexturesDirty = true;
    /** @internal */
    public _areFresnelDirty = true;
    /** @internal */
    public _areMiscDirty = true;
    /** @internal */
    public _arePrePassDirty = true;
    /** @internal */
    public _areImageProcessingDirty = true;

    /** @internal */
    public _normals = false;
    /** @internal */
    public _uvs = false;

    /** @internal */
    public _needNormals = false;
    /** @internal */
    public _needUVs = false;

    protected _externalProperties?: { [name: string]: { type: string; default: any } };

    [id: string]: any;

    /**
     * Creates a new instance
     * @param externalProperties list of external properties to inject into the object
     */
    constructor(externalProperties?: { [name: string]: { type: string; default: any } }) {
        this._externalProperties = externalProperties;

        // Initialize External Properties
        if (externalProperties) {
            for (const prop in externalProperties) {
                if (Object.prototype.hasOwnProperty.call(externalProperties, prop)) {
                    this._setDefaultValue(prop);
                }
            }
        }
    }

    /**
     * Specifies if the material needs to be re-calculated
     */
    public get isDirty(): boolean {
        return this._isDirty;
    }

    /**
     * Marks the material to indicate that it has been re-calculated
     */
    public markAsProcessed() {
        this._isDirty = false;
        this._areAttributesDirty = false;
        this._areTexturesDirty = false;
        this._areFresnelDirty = false;
        this._areLightsDirty = false;
        this._areLightsDisposed = false;
        this._areMiscDirty = false;
        this._arePrePassDirty = false;
        this._areImageProcessingDirty = false;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the material to indicate that it needs to be re-calculated
     */
    public markAsUnprocessed() {
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the material to indicate all of its defines need to be re-calculated
     */
    public markAllAsDirty() {
        this._areTexturesDirty = true;
        this._areAttributesDirty = true;
        this._areLightsDirty = true;
        this._areFresnelDirty = true;
        this._areMiscDirty = true;
        this._arePrePassDirty = true;
        this._areImageProcessingDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the material to indicate that image processing needs to be re-calculated
     */
    public markAsImageProcessingDirty() {
        this._areImageProcessingDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the material to indicate the lights need to be re-calculated
     * @param disposed Defines whether the light is dirty due to dispose or not
     */
    public markAsLightDirty(disposed = false) {
        this._areLightsDirty = true;
        this._areLightsDisposed = this._areLightsDisposed || disposed;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the attribute state as changed
     */
    public markAsAttributesDirty() {
        this._areAttributesDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the texture state as changed
     */
    public markAsTexturesDirty() {
        this._areTexturesDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the fresnel state as changed
     */
    public markAsFresnelDirty() {
        this._areFresnelDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the misc state as changed
     */
    public markAsMiscDirty() {
        this._areMiscDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Marks the prepass state as changed
     */
    public markAsPrePassDirty() {
        this._arePrePassDirty = true;
        this._isDirty = true;
        this._drawBindFlags = 0;
    }

    /**
     * Adds a key to the list
     * @param key defines the name of the key
     * @internal
     */
    protected _addKey(key: string): void {
        this._keys.push(key);
        this._lightKeys = null;
    }

    /**
     * Rebuilds the material defines
     */
    public rebuild() {
        this._keys.length = 0;
        this._lightKeys = null;
        this._drawBindFlags = 0;

        for (const key of Object.keys(this)) {
            if (key[0] === "_") {
                continue;
            }

            this._addKey(key);
        }

        if (this._externalProperties) {
            for (const name in this._externalProperties) {
                if (this._keys.indexOf(name) === -1) {
                    this._addKey(name);
                }
            }
        }
    }

    /**
     * Specifies if two material defines are equal
     * @param other - A material define instance to compare to
     * @returns - Boolean indicating if the material defines are equal (true) or not (false)
     */
    public isEqual(other: MaterialDefines): boolean {
        if (this._keys.length !== other._keys.length) {
            return false;
        }

        for (let index = 0; index < this._keys.length; index++) {
            const prop = this._keys[index];

            if ((<any>this)[prop] !== (<any>other)[prop]) {
                return false;
            }
        }

        return true;
    }

    /**
     * Clones this instance's defines to another instance
     * @param other - material defines to clone values to
     */
    public cloneTo(other: MaterialDefines): void {
        if (this._keys.length !== other._keys.length) {
            other._keys = this._keys.slice(0);
            other._lightKeys = null;
        }

        for (let index = 0; index < this._keys.length; index++) {
            const prop = this._keys[index];

            (<any>other)[prop] = (<any>this)[prop];
        }
        other._drawBindFlags = 0;
    }

    /**
     * Resets the material define values
     */
    public reset(): void {
        for (const prop of this._keys) {
            this._setDefaultValue(prop);
        }
        this._drawBindFlags = 0;
    }

    private _setDefaultValue(prop: string): void {
        const type = this._externalProperties?.[prop]?.type ?? typeof (<any>this)[prop];
        const defValue = this._externalProperties?.[prop]?.default;

        switch (type) {
            case "number":
                (<any>this)[prop] = defValue ?? 0;
                break;
            case "string":
                (<any>this)[prop] = defValue ?? "";
                break;
            default:
                (<any>this)[prop] = defValue ?? false;
                break;
        }
    }

    /**
     * Converts the material define values to a string
     * @returns - String of material define information
     */
    public toString(): string {
        // The lights' defines go first, in one order whenever each light came: a material that gains a light later would otherwise compile a
        // second effect for the same shader. The others keep the order they were added in. A string with a line break is text of its own, whose
        // directives read the defines before it, as a plugin's can: no light's define crosses it. Decided here, on the values written out, after
        // every writer of the defines (a plugin's prepareDefines among them); which keys are lights' and their order are kept with the key list
        const keys = this._keys;
        const { isLight, order } = this._lightKeys ?? (this._lightKeys = this._classifyKeys());
        const hasLights = order.length > 0;
        let segment = 0;
        let others = "";
        LightTexts[0] = "";

        // A segment ends with a text of its own, or with the last key
        for (let index = 0; index < keys.length; index++) {
            const prop = keys[index];
            const value = (<any>this)[prop];
            const ownText = IsOwnText(value);
            if (hasLights && isLight[index]) {
                SegmentOfLight[index] = segment;
                if (!ownText) {
                    continue;
                }
            }
            others += DefineText(prop, value);
            if (ownText) {
                OtherTexts[segment++] = others;
                LightTexts[segment] = "";
                others = "";
            }
        }
        OtherTexts[segment] = others;

        // The lights, by name, each to its segment
        for (let index = 0; index < order.length; index++) {
            const light = order[index];
            const value = (<any>this)[keys[light]];
            if (!IsOwnText(value)) {
                LightTexts[SegmentOfLight[light]] += DefineText(keys[light], value);
            }
        }

        let result = "";
        for (let index = 0; index <= segment; index++) {
            result += LightTexts[index] + OtherTexts[index];
            LightTexts[index] = OtherTexts[index] = "";
        }

        return result;
    }

    private _classifyKeys(): ILightKeys {
        const keys = this._keys;
        let lightKeys = NoLightKeys;
        for (let index = 0; index < keys.length; index++) {
            if (!RegexLightDefine.test(keys[index]) || this._externalProperties?.[keys[index]] !== undefined) {
                continue;
            }
            if (lightKeys === NoLightKeys) {
                lightKeys = { isLight: new Array<boolean>(keys.length).fill(false), order: [] };
            }
            lightKeys.isLight[index] = true;
            lightKeys.order.push(index);
        }
        if (lightKeys !== NoLightKeys) {
            lightKeys.order.sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : 0));
        }
        return lightKeys;
    }

    /**
     * Returns the packed {@link MaterialDrawBindFlags} bitmask for this defines instance, caching it when `!isDirty`.
     * @internal
     */
    public _getDrawBindFlags(): number {
        const cached = this._drawBindFlags;
        if (!this._isDirty && (cached & MaterialDrawBindFlags.Initialized) !== 0) {
            return cached;
        }
        const self = this as Record<string, any>;
        const flags =
            MaterialDrawBindFlags.Initialized |
            (self["OBJECTSPACE_NORMALMAP"] ? MaterialDrawBindFlags.ObjectSpaceNormalMap : 0) |
            (self["BENTNORMAL"] ? MaterialDrawBindFlags.BentNormal : 0) |
            (self["ENVIRONMENTBRDF"] ? MaterialDrawBindFlags.EnvironmentBrdf : 0) |
            (self["REFLECTANCE"] ? MaterialDrawBindFlags.Reflectance : 0) |
            (self["PREPASS"] ? MaterialDrawBindFlags.PrePass : 0) |
            (self["CLUSTLIGHT_BATCH"] ? MaterialDrawBindFlags.ClustLightBatch : 0) |
            (self["NUM_MORPH_INFLUENCERS"] ? MaterialDrawBindFlags.HasMorphInfluencers : 0) |
            (self["BAKED_VERTEX_ANIMATION_TEXTURE"] ? MaterialDrawBindFlags.BakedVertexAnimationTexture : 0) |
            (self["INSTANCES"] ? MaterialDrawBindFlags.Instances : 0) |
            (self["LOGARITHMICDEPTH"] ? MaterialDrawBindFlags.LogarithmicDepth : 0) |
            (self["SPECULARTERM"] ? MaterialDrawBindFlags.SpecularTerm : 0) |
            (self["LODBASEDMICROSFURACE"] ? MaterialDrawBindFlags.LodBasedMicrosurface : 0) |
            (self["MULTIVIEW"] ? MaterialDrawBindFlags.Multiview : 0) |
            (self["REFLECTIONMAP_EYE_LAYERS"] ? MaterialDrawBindFlags.ReflectionMapEyeLayers : 0) |
            (self["USEIRRADIANCEMAP"] ? MaterialDrawBindFlags.UseIrradianceMap : 0) |
            (self["ALPHATEST"] ? MaterialDrawBindFlags.AlphaTest : 0) |
            (self["FRESNEL"] ? MaterialDrawBindFlags.Fresnel : 0);
        if (!this._isDirty) {
            this._drawBindFlags = flags;
        }
        return flags;
    }
}
