import { type Nullable } from "core/types";
import { Color3 } from "core/Maths/math.color";
import { Texture } from "core/Materials/Textures/texture";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Constants } from "core/Engines/constants";
import { Deferred } from "core/Misc/deferred";

import { type Scene } from "core/scene";
import { type AssetContainer } from "core/assetContainer";
/**
 * Class reading and parsing the MTL file bundled with the obj file.
 */
export class MTLFileLoader {
    /**
     * Invert Y-Axis of referenced textures on load
     */
    public static INVERT_TEXTURE_Y = true;

    /**
     * All material loaded from the mtl will be set here
     */
    public materials: StandardMaterial[] = [];

    /**
     * This function will read the mtl file and create each material described inside
     * This function could be improve by adding :
     * -some component missing (Ni, Tf...)
     * -including the specific options available
     *
     * @param scene defines the scene the material will be created in
     * @param data defines the mtl data to parse
     * @param rootUrl defines the rooturl to use in order to load relative dependencies
     * @param assetContainer defines the asset container to store the material in (can be null)
     * @param invertTextureY defines whether referenced textures are inverted on the Y axis
     * @param materialNames defines which materials to load, or all materials if omitted
     * @param trackTextureLoading collects texture loading promises and starts delayed textures when true; defaults to false
     * @returns the texture loading promises, or an empty array when trackTextureLoading is false
     */
    public parseMTL(
        scene: Scene,
        data: string | ArrayBuffer,
        rootUrl: string,
        assetContainer: Nullable<AssetContainer>,
        invertTextureY = MTLFileLoader.INVERT_TEXTURE_Y,
        materialNames?: ReadonlySet<string>,
        trackTextureLoading = false
    ): Promise<void>[] {
        const textureLoadPromises: Nullable<Promise<void>[]> = trackTextureLoading ? [] : null;
        if (data instanceof ArrayBuffer) {
            return textureLoadPromises ?? [];
        }

        //Split the lines from the file
        const lines = data.split("\n");
        // whitespace char ie: [ \t\r\n\f]
        const delimiterPattern = /\s+/;
        //Array with RGB colors
        let color: number[];
        //New material
        let material: Nullable<StandardMaterial> = null;

        //Look at each line
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();

            // Blank line or comment
            if (line.length === 0 || line.charAt(0) === "#") {
                continue;
            }

            //Get the first parameter (keyword), which can be followed by any whitespace such as a tab
            const pos = line.search(/\s/);
            let key = pos >= 0 ? line.substring(0, pos) : line;
            key = key.toLowerCase();

            //Get the data following the key
            const value: string = pos >= 0 ? line.substring(pos + 1).trim() : "";

            //This mtl keyword will create the new material
            if (key === "newmtl") {
                //Check if it is the first material.
                // Materials specifications are described after this keyword.
                if (material) {
                    //Add the previous material in the material array.
                    this.materials.push(material);
                }
                if (materialNames && !materialNames.has(value)) {
                    material = null;
                    continue;
                }
                //Create a new material.
                // value is the name of the material read in the mtl file

                material = scene._executeWithBlockedEntityCollection(!!assetContainer, () => {
                    material = new StandardMaterial(value, scene);
                    material._parentContainer = assetContainer;
                    assetContainer?.materials.push(material);
                    return material;
                });
            } else if (key === "kd" && material) {
                // Diffuse color (color under white light) using RGB values

                //value  = "r g b"
                color = value.split(delimiterPattern, 3).map(parseFloat);
                //color = [r,g,b]
                //Set tghe color into the material
                material.diffuseColor = Color3.FromArray(color);
            } else if (key === "ka" && material) {
                // Ambient color (color under shadow) using RGB values

                //value = "r g b"
                color = value.split(delimiterPattern, 3).map(parseFloat);
                //color = [r,g,b]
                //Set tghe color into the material
                material.ambientColor = Color3.FromArray(color);
            } else if (key === "ks" && material) {
                // Specular color (color when light is reflected from shiny surface) using RGB values

                //value = "r g b"
                color = value.split(delimiterPattern, 3).map(parseFloat);
                //color = [r,g,b]
                //Set the color into the material
                material.specularColor = Color3.FromArray(color);
            } else if (key === "ke" && material) {
                // Emissive color using RGB values
                color = value.split(delimiterPattern, 3).map(parseFloat);
                material.emissiveColor = Color3.FromArray(color);
            } else if (key === "ns" && material) {
                //value = "Integer"
                material.specularPower = parseFloat(value);
            } else if (key === "d" && material) {
                //d is dissolve for current material. It mean alpha for BABYLON
                material.alpha = parseFloat(value);

                //Texture
                //This part can be improved by adding the possible options of texture
            } else if (key === "map_ka" && material) {
                // ambient texture map with a loaded image
                //We must first get the folder of the image
                material.ambientTexture = MTLFileLoader._GetTexture(rootUrl, value, scene, assetContainer, invertTextureY, textureLoadPromises);
            } else if (key === "map_kd" && material) {
                // Diffuse texture map with a loaded image
                material.diffuseTexture = MTLFileLoader._GetTexture(rootUrl, value, scene, assetContainer, invertTextureY, textureLoadPromises);
            } else if (key === "map_ks" && material) {
                // Specular texture map with a loaded image
                //We must first get the folder of the image
                material.specularTexture = MTLFileLoader._GetTexture(rootUrl, value, scene, assetContainer, invertTextureY, textureLoadPromises);
            } else if (key === "map_ns") {
                //Specular
                //Specular highlight component
                //We must first get the folder of the image
                //
                //Not supported by BABYLON
                //
                //    continue;
            } else if (key === "map_bump" && material) {
                //The bump texture
                const values = value.split(delimiterPattern);
                const bumpMultiplierIndex = values.indexOf("-bm");
                let bumpMultiplier: Nullable<string> = null;

                if (bumpMultiplierIndex >= 0) {
                    bumpMultiplier = values[bumpMultiplierIndex + 1];
                    values.splice(bumpMultiplierIndex, 2); // remove
                }

                material.bumpTexture = MTLFileLoader._GetTexture(rootUrl, values.join(" "), scene, assetContainer, invertTextureY, textureLoadPromises);
                if (material.bumpTexture && bumpMultiplier !== null) {
                    material.bumpTexture.level = parseFloat(bumpMultiplier);
                }
            } else if (key === "map_d" && material) {
                // The dissolve of the material
                material.opacityTexture = MTLFileLoader._GetTexture(rootUrl, value, scene, assetContainer, invertTextureY, textureLoadPromises);

                //Options for illumination
            } else if (key === "illum") {
                //Illumination
                if (value === "0") {
                    //That mean Kd == Kd
                } else if (value === "1") {
                    //Color on and Ambient on
                } else if (value === "2") {
                    //Highlight on
                } else if (value === "3") {
                    //Reflection on and Ray trace on
                } else if (value === "4") {
                    //Transparency: Glass on, Reflection: Ray trace on
                } else if (value === "5") {
                    //Reflection: Fresnel on and Ray trace on
                } else if (value === "6") {
                    //Transparency: Refraction on, Reflection: Fresnel off and Ray trace on
                } else if (value === "7") {
                    //Transparency: Refraction on, Reflection: Fresnel on and Ray trace on
                } else if (value === "8") {
                    //Reflection on and Ray trace off
                } else if (value === "9") {
                    //Transparency: Glass on, Reflection: Ray trace off
                } else if (value === "10") {
                    //Casts shadows onto invisible surfaces
                }
            } else {
                // console.log("Unhandled expression at line : " + i +'\n' + "with value : " + line);
            }
        }
        //At the end of the file, add the last material
        if (material) {
            this.materials.push(material);
        }

        return textureLoadPromises ?? [];
    }

    /**
     * Gets the minimum and maximum argument counts of a texture map option of the MTL format.
     * The optional arguments are only read when they are numbers.
     * @param token The token to check, such as `-s`
     * @returns The minimum and maximum argument counts, or null if the token is not an option
     */
    private static _GetTextureOptionArgumentCounts(token: string): Nullable<[number, number]> {
        switch (token.toLowerCase()) {
            case "-blendu":
            case "-blendv":
            case "-bm":
            case "-boost":
            case "-cc":
            case "-clamp":
            case "-imfchan":
            case "-texres":
            case "-type":
                return [1, 1];
            case "-mm":
                return [2, 2];
            case "-o":
            case "-s":
            case "-t":
                return [1, 3];
            default:
                return null;
        }
    }

    /**
     * Removes the options (such as `-s 2 2 1` or `-blendu off`) that can precede the file name of a texture map.
     * @param value The value of the texture map statement
     * @returns The file name of the texture
     */
    private static _RemoveTextureOptions(value: string): string {
        const tokens = value.split(/\s+/);
        let index = 0;
        while (index < tokens.length) {
            const argumentCounts = MTLFileLoader._GetTextureOptionArgumentCounts(tokens[index]);
            // Stop at the first token that is not an option, and always leave at least one token for the file name.
            if (!argumentCounts || index + argumentCounts[0] >= tokens.length - 1) {
                break;
            }
            const [minimum, maximum] = argumentCounts;
            let next = index + 1 + minimum;
            while (next < index + 1 + maximum && next < tokens.length - 1 && !isNaN(Number(tokens[next]))) {
                next++;
            }
            index = next;
        }
        return index === 0 ? value : tokens.slice(index).join(" ");
    }

    /**
     * Gets the texture for the material.
     *
     * If the material is imported from input file,
     * We sanitize the url to ensure it takes the texture from aside the material.
     *
     * @param rootUrl The root url to load from
     * @param value The value stored in the mtl
     * @param scene
     * @param assetContainer The asset container to store the texture in
     * @param invertTextureY Whether to invert the texture on the Y axis
     * @param textureLoadPromises The promises to wait for when loading asynchronously
     * @returns The Texture
     */
    private static _GetTexture(
        rootUrl: string,
        value: string,
        scene: Scene,
        assetContainer: Nullable<AssetContainer>,
        invertTextureY: boolean,
        textureLoadPromises?: Nullable<Promise<void>[]>
    ): Nullable<Texture> {
        value = MTLFileLoader._RemoveTextureOptions(value);
        if (!value) {
            return null;
        }

        let url = rootUrl;
        // Load from input file.
        if (rootUrl === "file:") {
            let lastDelimiter = value.lastIndexOf("\\");
            if (lastDelimiter === -1) {
                lastDelimiter = value.lastIndexOf("/");
            }

            if (lastDelimiter > -1) {
                url += value.substring(lastDelimiter + 1);
            } else {
                url += value;
            }
        }
        // Not from input file.
        else {
            url += value;
        }

        const deferred = textureLoadPromises ? new Deferred<void>() : null;
        if (deferred) {
            // Parsing may throw before returning the array. Observe rejection without changing the original promise returned to the caller.
            // eslint-disable-next-line github/no-then
            void deferred.promise.catch(() => undefined);
            textureLoadPromises!.push(deferred.promise);
        }

        const texture = scene._executeWithBlockedEntityCollection(!!assetContainer, () => {
            const result = new Texture(url, scene, {
                invertY: invertTextureY,
                onLoad: deferred?.resolve,
                onError: (message, exception) => {
                    if (deferred) {
                        deferred.reject(new Error(`${url}: ${exception?.message || message || "Failed to load texture"}`));
                    }
                },
            });
            result._parentContainer = assetContainer;
            assetContainer?.textures.push(result);
            return result;
        });

        // A container is not rendered yet, so delayed loading cannot wait for a material bind.
        if (deferred && texture.delayLoadState === Constants.DELAYLOADSTATE_NOTLOADED) {
            texture.delayLoad();
        }
        return texture;
    }
}
