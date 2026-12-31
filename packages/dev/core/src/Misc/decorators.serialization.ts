import { type FresnelParameters } from "../Materials/fresnelParameters";
import { type ImageProcessingConfiguration } from "../Materials/imageProcessingConfiguration";
import { _WarnImport } from "./devTools";
import { type ColorCurves } from "../Materials/colorCurves";
import { type Scene } from "../scene";
import { type Nullable } from "../types";
import { type BaseTexture } from "../Materials/Textures/baseTexture";
import { type IAnimatable } from "../Animations/animatable.interface";
import { Tags } from "./tags";
import { Color3, Color4 } from "../Maths/math.color.pure";
import { Matrix, Quaternion, Vector2, Vector3, Vector4 } from "../Maths/math.vector.pure";
import { type Camera } from "../Cameras/camera";
import { GetMergedStore } from "./decorators.functions";
import { SerializedFieldType } from "./decorators.serializationUtilities";

/** @internal */
export interface ICopySourceOptions {
    /*
     * if a texture is used in more than one channel (e.g diffuse and opacity),
     * only clone it once and reuse it on the other channels. Default false
     */
    cloneTexturesOnlyOnce?: boolean;

    /**
     * names of the properties not to copy
     */
    excludedProperties?: readonly string[];
}

const CopySource = function <T>(creationFunction: () => T, source: T, instanciate: boolean, options: ICopySourceOptions = {}): T {
    const destination = creationFunction();

    // Tags
    if (Tags && Tags.HasTags(source)) {
        Tags.AddTagsTo(destination, Tags.GetTags(source, true));
    }

    const classStore = GetMergedStore(destination);

    // Map from source texture uniqueId to destination texture
    const textureMap: Record<number, any> = {};

    // Properties
    for (const property in classStore) {
        if (options.excludedProperties?.includes(property)) {
            continue;
        }

        const propertyDescriptor = classStore[property];
        const sourceProperty = (<any>source)[property];
        const propertyType = propertyDescriptor.type;

        if (sourceProperty !== undefined && sourceProperty !== null && (property !== "uniqueId" || SerializationHelper.AllowLoadingUniqueId)) {
            switch (propertyType) {
                case SerializedFieldType.VALUE:
                case SerializedFieldType.MESH:
                case SerializedFieldType.IMAGE_PROCESSING:
                case SerializedFieldType.CAMERA:
                    if (typeof sourceProperty.slice === "function") {
                        (<any>destination)[property] = sourceProperty.slice();
                    } else {
                        (<any>destination)[property] = sourceProperty;
                    }
                    break;
                case SerializedFieldType.TEXTURE:
                    if (options.cloneTexturesOnlyOnce && textureMap[sourceProperty.uniqueId]) {
                        (<any>destination)[property] = textureMap[sourceProperty.uniqueId];
                    } else {
                        (<any>destination)[property] = instanciate || sourceProperty.isRenderTarget ? sourceProperty : sourceProperty.clone();
                        textureMap[sourceProperty.uniqueId] = (<any>destination)[property];
                    }
                    break;
                case SerializedFieldType.COLOR3:
                case SerializedFieldType.FRESNEL_PARAMETERS:
                case SerializedFieldType.VECTOR2:
                case SerializedFieldType.VECTOR3:
                case SerializedFieldType.COLOR_CURVES:
                case SerializedFieldType.COLOR4:
                case SerializedFieldType.QUATERNION:
                case SerializedFieldType.MATRIX:
                case SerializedFieldType.VECTOR4:
                    (<any>destination)[property] = instanciate ? sourceProperty : sourceProperty.clone();
                    break;
            }
        }
    }

    return destination;
};

/**
 * Class used to help serialization objects
 */
export class SerializationHelper {
    /**
     * Gets or sets a boolean to indicate if the UniqueId property should be serialized
     */
    public static AllowLoadingUniqueId = false;

    /**
     * @internal
     */
    public static _ImageProcessingConfigurationParser = (sourceProperty: any): ImageProcessingConfiguration => {
        throw _WarnImport("ImageProcessingConfiguration");
    };

    /**
     * @internal
     */
    public static _FresnelParametersParser = (sourceProperty: any): FresnelParameters => {
        throw _WarnImport("FresnelParameters");
    };

    /**
     * @internal
     */
    public static _ColorCurvesParser = (sourceProperty: any): ColorCurves => {
        throw _WarnImport("ColorCurves");
    };

    /**
     * @internal
     */
    public static _TextureParser = (sourceProperty: any, scene: Scene, rootUrl: string): Nullable<BaseTexture> => {
        throw _WarnImport("Texture");
    };

    /**
     * Appends the serialized animations from the source animations
     * @param source Source containing the animations
     * @param destination Target to store the animations
     */
    public static AppendSerializedAnimations(source: IAnimatable, destination: any): void {
        if (source.animations) {
            destination.animations = [];
            for (let animationIndex = 0; animationIndex < source.animations.length; animationIndex++) {
                const animation = source.animations[animationIndex];

                destination.animations.push(animation.serialize());
            }
        }
    }

    /**
     * Static function used to serialized a specific entity
     * @param entity defines the entity to serialize
     * @param serializationObject defines the optional target object where serialization data will be stored
     * @returns a JSON compatible object representing the serialization of the entity
     */
    public static Serialize<T>(entity: T, serializationObject?: any): any {
        if (!serializationObject) {
            serializationObject = {};
        }

        // Tags
        if (Tags) {
            serializationObject.tags = Tags.GetTags(entity);
        }

        const serializedProperties = GetMergedStore(entity);

        // Properties
        for (const property in serializedProperties) {
            const propertyDescriptor = serializedProperties[property];
            const targetPropertyName = propertyDescriptor.sourceName || property;
            const propertyType = propertyDescriptor.type;
            const sourceProperty = (<any>entity)[property];

            if (sourceProperty !== undefined && sourceProperty !== null && (property !== "uniqueId" || SerializationHelper.AllowLoadingUniqueId)) {
                switch (propertyType) {
                    case SerializedFieldType.VALUE:
                        if (Array.isArray(sourceProperty)) {
                            serializationObject[targetPropertyName] = sourceProperty.slice();
                        } else {
                            serializationObject[targetPropertyName] = sourceProperty;
                        }
                        break;
                    case SerializedFieldType.TEXTURE:
                        serializationObject[targetPropertyName] = sourceProperty.serialize();
                        break;
                    case SerializedFieldType.COLOR3:
                        serializationObject[targetPropertyName] = sourceProperty.asArray();
                        break;
                    case SerializedFieldType.FRESNEL_PARAMETERS:
                        serializationObject[targetPropertyName] = sourceProperty.serialize();
                        break;
                    case SerializedFieldType.VECTOR2:
                        serializationObject[targetPropertyName] = sourceProperty.asArray();
                        break;
                    case SerializedFieldType.VECTOR3:
                        serializationObject[targetPropertyName] = sourceProperty.asArray();
                        break;
                    case SerializedFieldType.MESH:
                        serializationObject[targetPropertyName] = sourceProperty.id;
                        break;
                    case SerializedFieldType.COLOR_CURVES:
                        serializationObject[targetPropertyName] = sourceProperty.serialize();
                        break;
                    case SerializedFieldType.COLOR4:
                        serializationObject[targetPropertyName] = (<Color4>sourceProperty).asArray();
                        break;
                    case SerializedFieldType.IMAGE_PROCESSING:
                        serializationObject[targetPropertyName] = (<ImageProcessingConfiguration>sourceProperty).serialize();
                        break;
                    case SerializedFieldType.QUATERNION:
                        serializationObject[targetPropertyName] = (<Quaternion>sourceProperty).asArray();
                        break;
                    case SerializedFieldType.CAMERA:
                        serializationObject[targetPropertyName] = (<Camera>sourceProperty).id;
                        break;
                    case SerializedFieldType.MATRIX:
                        serializationObject[targetPropertyName] = (<Matrix>sourceProperty).asArray();
                        break;
                    case SerializedFieldType.VECTOR4:
                        serializationObject[targetPropertyName] = (<Vector4>sourceProperty).asArray();
                        break;
                }
            }
        }

        return serializationObject;
    }

    /**
     * Deletes the textures from the serialized data of an entity
     * @param serializationObject the serialized data, which can be undefined
     * @param entity the entity the data was serialized from
     * @internal
     */
    public static _DeleteTextures(serializationObject: any, entity: any): void {
        if (!serializationObject) {
            return;
        }

        const classStore = GetMergedStore(entity);
        for (const property in classStore) {
            if (classStore[property].type === SerializedFieldType.TEXTURE) {
                delete serializationObject[classStore[property].sourceName || property];
            }
        }
    }

    /**
     * Given a source json and a destination object in a scene, this function will parse the source and will try to apply its content to the destination object
     * @param source the source json data
     * @param destination the destination object
     * @param scene the scene where the object is
     * @param rootUrl root url to use to load assets
     */
    public static ParseProperties(source: any, destination: any, scene: Nullable<Scene>, rootUrl: Nullable<string>) {
        if (!rootUrl) {
            rootUrl = "";
        }

        const classStore = GetMergedStore(destination);

        // Properties
        for (const property in classStore) {
            const propertyDescriptor = classStore[property];
            const sourceProperty = source[propertyDescriptor.sourceName || property];
            const propertyType = propertyDescriptor.type;

            if (sourceProperty !== undefined && sourceProperty !== null && (property !== "uniqueId" || SerializationHelper.AllowLoadingUniqueId)) {
                const dest = destination;
                switch (propertyType) {
                    case SerializedFieldType.VALUE:
                        dest[property] = sourceProperty;
                        break;
                    case SerializedFieldType.TEXTURE:
                        if (scene) {
                            dest[property] = SerializationHelper._TextureParser(sourceProperty, scene, rootUrl);
                        }
                        break;
                    case SerializedFieldType.COLOR3:
                        dest[property] = Color3.FromArray(sourceProperty);
                        break;
                    case SerializedFieldType.FRESNEL_PARAMETERS:
                        dest[property] = SerializationHelper._FresnelParametersParser(sourceProperty);
                        break;
                    case SerializedFieldType.VECTOR2:
                        dest[property] = Vector2.FromArray(sourceProperty);
                        break;
                    case SerializedFieldType.VECTOR3:
                        dest[property] = Vector3.FromArray(sourceProperty);
                        break;
                    case SerializedFieldType.MESH:
                        if (scene) {
                            dest[property] = scene.getLastMeshById(sourceProperty);
                        }
                        break;
                    case SerializedFieldType.COLOR_CURVES:
                        dest[property] = SerializationHelper._ColorCurvesParser(sourceProperty);
                        break;
                    case SerializedFieldType.COLOR4:
                        dest[property] = Color4.FromArray(sourceProperty);
                        break;
                    case SerializedFieldType.IMAGE_PROCESSING:
                        dest[property] = SerializationHelper._ImageProcessingConfigurationParser(sourceProperty);
                        break;
                    case SerializedFieldType.QUATERNION:
                        dest[property] = Quaternion.FromArray(sourceProperty);
                        break;
                    case SerializedFieldType.CAMERA:
                        if (scene) {
                            dest[property] = scene.getCameraById(sourceProperty);
                        }
                        break;
                    case SerializedFieldType.MATRIX:
                        dest[property] = Matrix.FromArray(sourceProperty);
                        break;
                    case SerializedFieldType.VECTOR4:
                        dest[property] = Vector4.FromArray(sourceProperty);
                        break;
                }
            }
        }
    }

    /**
     * Creates a new entity from a serialization data object
     * @param creationFunction defines a function used to instanciated the new entity
     * @param source defines the source serialization data
     * @param scene defines the hosting scene
     * @param rootUrl defines the root url for resources
     * @returns a new entity
     */
    public static Parse<T>(creationFunction: () => T, source: any, scene: Nullable<Scene>, rootUrl: Nullable<string> = null): T {
        const destination = creationFunction();

        // Tags
        if (Tags) {
            Tags.AddTagsTo(destination, source.tags);
        }

        SerializationHelper.ParseProperties(source, destination, scene, rootUrl);

        return destination;
    }

    /**
     * Clones an object
     * @param creationFunction defines the function used to instanciate the new object
     * @param source defines the source object
     * @param options defines the options to use
     * @returns the cloned object
     */
    public static Clone<T>(creationFunction: () => T, source: T, options: ICopySourceOptions = {}): T {
        return CopySource(creationFunction, source, false, options);
    }

    /**
     * Instanciates a new object based on a source one (some data will be shared between both object)
     * @param creationFunction defines the function used to instanciate the new object
     * @param source defines the source object
     * @returns the new object
     */
    public static Instanciate<T>(creationFunction: () => T, source: T): T {
        return CopySource(creationFunction, source, true);
    }
}
