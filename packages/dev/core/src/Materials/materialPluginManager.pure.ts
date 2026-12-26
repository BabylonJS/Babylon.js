/** This file must only contain pure code and pure imports */

import { type _IProcessingOptions, type ShaderCustomProcessingFunction } from "../Engines/Processors/shaderProcessingOptions";
import { type Nullable } from "../types";
import { Material } from "./material.pure";
import {
    type MaterialPluginPrepareEffect,
    type MaterialPluginBindForSubMesh,
    type MaterialPluginDisposed,
    type MaterialPluginGetActiveTextures,
    type MaterialPluginGetAnimatables,
    type MaterialPluginGetDefineNames,
    type MaterialPluginHasTexture,
    type MaterialPluginIsReadyForSubMesh,
    type MaterialPluginPrepareDefines,
    type MaterialPluginPrepareUniformBuffer,
    type MaterialPluginHardBindForSubMesh,
    type MaterialPluginHasRenderTargetTextures,
    type MaterialPluginFillRenderTargetTextures,
    MaterialPluginEvent,
} from "./materialPluginEvent";
import { type Observer } from "core/Misc/observable.pure";
import { EngineStore } from "../Engines/engineStore";

import { type Scene } from "../scene.pure";
import { type AbstractEngine } from "../Engines/abstractEngine.pure";
import { type MaterialPluginBase } from "./materialPluginBase.pure";
import { type MaterialDefines } from "./materialDefines";
import { ProcessIncludes } from "../Engines/Processors/shaderProcessor";
import { ShaderLanguage } from "./shaderLanguage";
import { ShaderStore } from "../Engines/shaderStore";

const RxOption = /*#__PURE__*/ new RegExp("^([gimus]+)!");

/**
 * Class that manages the plugins of a material
 * @since 5.0
 */
export class MaterialPluginManager {
    /** Map a plugin class name to a #define name (used in the vertex/fragment shaders as a marker of the plugin usage) */
    private static _MaterialPluginClassToMainDefine: { [name: string]: string } = {};
    private static _MaterialPluginCounter: number = 0;
    /** Define whose value is the layout of the uniforms the plugins add to the uniform buffer, part of the identity of the effect in the effect cache */
    private static readonly _UniformLayoutDefine = "MATERIALPLUGIN_UNIFORMLAYOUT";

    protected _material: Material;
    protected _scene: Scene;
    protected _engine: AbstractEngine;
    /** @internal */
    public _plugins: MaterialPluginBase[] = [];
    protected _activePlugins: MaterialPluginBase[] = [];
    private readonly _pluginSamplerCounts = new WeakMap<MaterialPluginBase, number>();
    private readonly _samplerCountScratch: string[] = [];

    /**
     * @internal Whether an active plugin binds what can change on each draw: one that binds on extra events (hard bind), or one that does
     * not declare it binds only values of its material and the scene (see MaterialPluginBase._bindsMaterialValuesOnly)
     */
    public get _bindsOnEachDraw(): boolean {
        const plugins = this._activePlugins;
        for (let i = 0; i < plugins.length; i++) {
            if (plugins[i].registerForExtraEvents || !plugins[i]._bindsMaterialValuesOnly) {
                return true;
            }
        }
        return false;
    }
    protected _activePluginsForExtraEvents: MaterialPluginBase[] = [];
    protected _codeInjectionPoints: { [shaderType: string]: { [codeName: string]: boolean } };
    protected _defineNamesFromPlugins?: { [name: string]: { type: string; default: any } };
    protected _uboDeclaration: string;
    protected _vertexDeclaration: string;
    protected _fragmentDeclaration: string;
    protected _uniformList: string[];
    protected _samplerList: string[];
    protected _uboList: string[];
    /** Value of the layout define: "L" then the name, type, size and array size (when not 0) of each uniform the plugins add to the uniform buffer, in order ("0": none) */
    protected _uniformLayout = "0";

    /**
     * Creates a new instance of the plugin manager
     * @param material material that this manager will manage the plugins for
     */
    constructor(material: Material) {
        this._material = material;
        this._scene = material.getScene();
        this._engine = this._scene.getEngine();
    }

    /**
     * @internal
     */
    public _addPlugin(plugin: MaterialPluginBase): boolean {
        for (let i = 0; i < this._plugins.length; ++i) {
            if (this._plugins[i].name === plugin.name) {
                return false;
            }
        }

        if (this._material._uniformBufferLayoutBuilt) {
            this._material.resetDrawCache();
            this._material._createUniformBuffer();
        }

        if (!plugin.isCompatible(this._material.shaderLanguage)) {
            // eslint-disable-next-line no-throw-literal
            throw `The plugin "${plugin.name}" can't be added to the material "${this._material.name}" because the plugin is not compatible with the shader language of the material.`;
        }

        const pluginClassName = plugin.getClassName();
        if (!MaterialPluginManager._MaterialPluginClassToMainDefine[pluginClassName]) {
            MaterialPluginManager._MaterialPluginClassToMainDefine[pluginClassName] = "MATERIALPLUGIN_" + ++MaterialPluginManager._MaterialPluginCounter;
        }

        this._material._callbackPluginEventGeneric = (id, info) => this._handlePluginEvent(id, info);

        this._plugins.push(plugin);
        this._plugins.sort((a, b) => a.priority - b.priority);

        this._codeInjectionPoints = {};

        const defineNamesFromPlugins: { [name: string]: { type: string; default: any } } = {
            [MaterialPluginManager._UniformLayoutDefine]: { type: "string", default: "0" },
        };

        for (const plugin of this._plugins) {
            // Every registered plugin (enabled or not) needs its marker: disabled plugins still add their uniforms to the UBO layout
            defineNamesFromPlugins[MaterialPluginManager._MaterialPluginClassToMainDefine[plugin.getClassName()]] = {
                type: "boolean",
                default: true,
            };
            plugin.collectDefines(defineNamesFromPlugins);
            this._collectPointNames("vertex", plugin.getCustomCode("vertex", this._material.shaderLanguage));
            this._collectPointNames("fragment", plugin.getCustomCode("fragment", this._material.shaderLanguage));
        }

        this._defineNamesFromPlugins = defineNamesFromPlugins;

        return true;
    }

    /**
     * @internal
     */
    public _activatePlugin(plugin: MaterialPluginBase): void {
        if (this._activePlugins.indexOf(plugin) === -1) {
            this._activePlugins.push(plugin);
            this._activePlugins.sort((a, b) => a.priority - b.priority);

            this._material._callbackPluginEventIsReadyForSubMesh = this._handlePluginEventIsReadyForSubMesh.bind(this);
            this._material._callbackPluginEventPrepareDefinesBeforeAttributes = this._handlePluginEventPrepareDefinesBeforeAttributes.bind(this);
            this._material._callbackPluginEventPrepareDefines = this._handlePluginEventPrepareDefines.bind(this);
            this._material._callbackPluginEventBindForSubMesh = this._handlePluginEventBindForSubMesh.bind(this);

            if (plugin.registerForExtraEvents) {
                this._activePluginsForExtraEvents.push(plugin);
                this._activePluginsForExtraEvents.sort((a, b) => a.priority - b.priority);
                this._material._callbackPluginEventHasRenderTargetTextures = this._handlePluginEventHasRenderTargetTextures.bind(this);
                this._material._callbackPluginEventFillRenderTargetTextures = this._handlePluginEventFillRenderTargetTextures.bind(this);
                this._material._callbackPluginEventHardBindForSubMesh = this._handlePluginEventHardBindForSubMesh.bind(this);
            }
        }
    }

    /**
     * Gets a plugin from the list of plugins managed by this manager
     * @param name name of the plugin
     * @returns the plugin if found, else null
     */
    public getPlugin<T = MaterialPluginBase>(name: string): Nullable<T> {
        for (let i = 0; i < this._plugins.length; ++i) {
            if (this._plugins[i].name === name) {
                return this._plugins[i] as T;
            }
        }
        return null;
    }

    /**
     * @internal
     * @param defines the prepared material defines
     * @returns the number of fragment samplers to reserve for enabled plugins
     */
    public _getFragmentSamplerCountForLightBudget(defines: MaterialDefines): number {
        let count = 0;
        const plugins = this._activePlugins;
        for (let i = 0; i < plugins.length; i++) {
            const plugin = plugins[i];
            if (!plugin._samplersEnabled) {
                continue;
            }
            const enabledCount = plugin._getFragmentSamplerCountForLightBudget(defines);
            if (enabledCount !== undefined) {
                count += enabledCount;
                continue;
            }
            let declaredCount = this._pluginSamplerCounts.get(plugin);
            if (declaredCount === undefined) {
                // Some materials prepare their light defines before building the uniform layout.
                const samplers = this._samplerCountScratch;
                samplers.length = 0;
                plugin.getSamplers(samplers);
                declaredCount = samplers.length;
                this._pluginSamplerCounts.set(plugin, declaredCount);
            }
            count += declaredCount;
        }
        return count;
    }

    protected _handlePluginEventIsReadyForSubMesh(eventData: MaterialPluginIsReadyForSubMesh): void {
        let isReady = true;
        for (const plugin of this._activePlugins) {
            isReady = isReady && plugin.isReadyForSubMesh(eventData.defines, this._scene, this._engine, eventData.subMesh);
        }
        eventData.isReadyForSubMesh = isReady;
    }

    protected _handlePluginEventPrepareDefinesBeforeAttributes(eventData: MaterialPluginPrepareDefines): void {
        for (const plugin of this._activePlugins) {
            plugin.prepareDefinesBeforeAttributes(eventData.defines, this._scene, eventData.mesh);
        }
    }

    protected _handlePluginEventPrepareDefines(eventData: MaterialPluginPrepareDefines): void {
        for (const plugin of this._activePlugins) {
            plugin.prepareDefines(eventData.defines, this._scene, eventData.mesh);
        }
    }

    protected _handlePluginEventHardBindForSubMesh(eventData: MaterialPluginHardBindForSubMesh): void {
        for (const plugin of this._activePluginsForExtraEvents) {
            plugin.hardBindForSubMesh(this._material._uniformBuffer, this._scene, this._engine, eventData.subMesh);
        }
    }

    protected _handlePluginEventBindForSubMesh(eventData: MaterialPluginBindForSubMesh): void {
        for (const plugin of this._activePlugins) {
            plugin.bindForSubMesh(this._material._uniformBuffer, this._scene, this._engine, eventData.subMesh);
        }
    }

    protected _handlePluginEventHasRenderTargetTextures(eventData: MaterialPluginHasRenderTargetTextures): void {
        let hasRenderTargetTextures = false;
        for (const plugin of this._activePluginsForExtraEvents) {
            hasRenderTargetTextures = plugin.hasRenderTargetTextures();
            if (hasRenderTargetTextures) {
                break;
            }
        }
        eventData.hasRenderTargetTextures = hasRenderTargetTextures;
    }

    protected _handlePluginEventFillRenderTargetTextures(eventData: MaterialPluginFillRenderTargetTextures): void {
        for (const plugin of this._activePluginsForExtraEvents) {
            plugin.fillRenderTargetTextures(eventData.renderTargets);
        }
    }

    protected _handlePluginEvent(
        id: number,
        info:
            | MaterialPluginGetActiveTextures
            | MaterialPluginGetAnimatables
            | MaterialPluginHasTexture
            | MaterialPluginDisposed
            | MaterialPluginGetDefineNames
            | MaterialPluginPrepareEffect
            | MaterialPluginPrepareUniformBuffer
    ): void {
        switch (id) {
            case MaterialPluginEvent.GetActiveTextures: {
                const eventData = info as MaterialPluginGetActiveTextures;
                for (const plugin of this._activePlugins) {
                    plugin.getActiveTextures(eventData.activeTextures);
                }
                break;
            }

            case MaterialPluginEvent.GetAnimatables: {
                const eventData = info as MaterialPluginGetAnimatables;
                for (const plugin of this._activePlugins) {
                    plugin.getAnimatables(eventData.animatables);
                }
                break;
            }

            case MaterialPluginEvent.HasTexture: {
                const eventData = info as MaterialPluginHasTexture;
                let hasTexture = false;
                for (const plugin of this._activePlugins) {
                    hasTexture = plugin.hasTexture(eventData.texture);
                    if (hasTexture) {
                        break;
                    }
                }
                eventData.hasTexture = hasTexture;
                break;
            }

            case MaterialPluginEvent.Disposed: {
                const eventData = info as MaterialPluginDisposed;
                for (const plugin of this._plugins) {
                    plugin.dispose(eventData.forceDisposeTextures);
                }
                break;
            }

            case MaterialPluginEvent.GetDefineNames: {
                const eventData = info as MaterialPluginGetDefineNames;
                eventData.defineNames = this._defineNamesFromPlugins;
                break;
            }

            case MaterialPluginEvent.PrepareEffect: {
                const eventData = info as MaterialPluginPrepareEffect;
                for (const plugin of this._activePlugins) {
                    eventData.fallbackRank = plugin.addFallbacks(eventData.defines, eventData.fallbacks, eventData.fallbackRank);
                    plugin.getAttributes(eventData.attributes, this._scene, eventData.mesh);
                }
                if (this._uniformList.length > 0) {
                    eventData.uniforms.push(...this._uniformList);
                }
                if (this._samplerList.length > 0) {
                    eventData.samplers.push(...this._samplerList);
                }
                if (this._uboList.length > 0) {
                    eventData.uniformBuffersNames.push(...this._uboList);
                }
                eventData.customCode = this._injectCustomCode(eventData, eventData.customCode);
                // The engine caches the effects by shader names and defines. The plugins declare their uniforms in priority order, and
                // two plugins can have the same defines in either order (two instances of a plugin class): the defines must tell the
                // layouts apart, or an effect compiled for another order is reused and reads the uniforms at the wrong offsets
                eventData.defines[MaterialPluginManager._UniformLayoutDefine] = this._uniformLayout;
                break;
            }

            case MaterialPluginEvent.PrepareUniformBuffer: {
                const eventData = info as MaterialPluginPrepareUniformBuffer;
                // the declarations are joined: grown with +=, each one would stay a string of many pieces (a rope) as long as the material
                const uboDeclaration: string[] = [];
                const uniformLayout: string[] = [];
                const vertexDeclaration: string[] = [];
                const fragmentDeclaration: string[] = [];
                this._uniformList = [];
                this._samplerList = [];
                this._uboList = [];
                const isWebGPU = this._material.shaderLanguage === ShaderLanguage.WGSL;
                for (const plugin of this._plugins) {
                    const uniforms = plugin.getUniforms(this._material.shaderLanguage);
                    if (uniforms) {
                        if (uniforms.ubo) {
                            for (const uniform of uniforms.ubo) {
                                if (uniform.size && uniform.type) {
                                    const arraySize = uniform.arraySize ?? 0;
                                    eventData.ubo.addUniform(uniform.name, uniform.size, arraySize);
                                    uniformLayout.push(
                                        arraySize > 0 ? `${uniform.name}:${uniform.type}:${uniform.size}:${arraySize}` : `${uniform.name}:${uniform.type}:${uniform.size}`
                                    );
                                    if (isWebGPU) {
                                        const declaration = eventData.ubo.useUbo ? "uniform<Material>" : "uniform";
                                        let type: string;
                                        switch (uniform.type) {
                                            case "mat4":
                                                type = "mat4x4f";
                                                break;
                                            case "float":
                                                type = "f32";
                                                break;
                                            default:
                                                type = `${uniform.type}f`;
                                                break;
                                        }

                                        if (arraySize > 0) {
                                            uboDeclaration.push(`${declaration} ${uniform.name}: array<${type}, ${arraySize}>;\n`);
                                        } else {
                                            uboDeclaration.push(`${declaration} ${uniform.name}: ${type};\n`);
                                        }
                                    } else {
                                        uboDeclaration.push(`${uniform.type} ${uniform.name}${arraySize > 0 ? `[${arraySize}]` : ""};\n`);
                                    }
                                }
                                this._uniformList.push(uniform.name);
                            }
                        }
                        if (uniforms.vertex) {
                            vertexDeclaration.push(uniforms.vertex + "\n");
                        }
                        if (uniforms.fragment) {
                            fragmentDeclaration.push(uniforms.fragment + "\n");
                        }

                        // These are uniforms which are used by the shader but not updated by the plugin directly.
                        // They still need to be present in the _uniformList so the Effect can determine their locations.
                        if (uniforms.externalUniforms) {
                            this._uniformList.push(...uniforms.externalUniforms);
                        }
                    }
                    const firstSampler = this._samplerList.length;
                    plugin.getSamplers(this._samplerList);
                    this._pluginSamplerCounts.set(plugin, this._samplerList.length - firstSampler);
                    plugin.getUniformBuffersNames(this._uboList);
                }
                this._uboDeclaration = uboDeclaration.join("");
                this._vertexDeclaration = vertexDeclaration.join("");
                this._fragmentDeclaration = fragmentDeclaration.join("");
                // the materials whose plugins add the same uniforms to the buffer in the same order, and declare the same uniforms outside
                // it, share the value, and so their effects. The value is the layout itself (identifiers, numbers, ":" and ","), followed
                // by the vertex and fragment declarations when there are any (";" then each one encoded, see _EncodeDeclaration), so it
                // lives in the effect cache with the effects compiled for it; it starts with a letter so that it is never read as a number
                // (a uniform named "Infinity..." would be by the WGSL processor, which turns numeric defines into constants)
                const layout = uniformLayout.join(",");
                if (this._vertexDeclaration || this._fragmentDeclaration) {
                    this._uniformLayout = `L${layout};${MaterialPluginManager._EncodeDeclaration(this._vertexDeclaration)};${MaterialPluginManager._EncodeDeclaration(this._fragmentDeclaration)}`;
                } else {
                    this._uniformLayout = layout ? "L" + layout : "0";
                }
                break;
            }
        }
    }

    // a declaration as letters, digits and "_" only, so that it fits on the line of a define and is read by no preprocessor: any other
    // character is written "_" and its code in 2 hexadecimal digits, or "_u" and 4 digits past 0xff. The result is cut in pieces of 64
    // characters, each one after a "D" and separated by ",": the GLSL preprocessor rejects longer tokens (256 characters in WebGL1,
    // 1024 in WebGL2), and a piece starting with a digit would be read as a number. The encoding is exact, and has no ";", which
    // separates the parts of the value
    private static _EncodeDeclaration(declaration: string): string {
        const encoded = declaration.replace(/[^A-Za-z0-9]/g, (character) => {
            const code = character.charCodeAt(0);
            return code < 0x100 ? "_" + code.toString(16).padStart(2, "0") : "_u" + code.toString(16).padStart(4, "0");
        });
        const pieces: string[] = [];
        for (let start = 0; start < encoded.length; start += 64) {
            pieces.push("D" + encoded.substring(start, start + 64));
        }
        return pieces.join(",");
    }

    protected _collectPointNames(shaderType: string, customCode: Nullable<{ [pointName: string]: string }> | undefined): void {
        if (!customCode) {
            return;
        }
        for (const pointName in customCode) {
            if (!this._codeInjectionPoints[shaderType]) {
                this._codeInjectionPoints[shaderType] = {};
            }
            this._codeInjectionPoints[shaderType][pointName] = true;
        }
    }

    protected _injectCustomCode(eventData: MaterialPluginPrepareEffect, existingCallback?: (shaderType: string, code: string) => string): ShaderCustomProcessingFunction {
        return (shaderType: string, code: string) => {
            if (existingCallback) {
                code = existingCallback(shaderType, code);
            }
            if (this._uboDeclaration) {
                code = code.replace("#define ADDITIONAL_UBO_DECLARATION", this._uboDeclaration);
            }
            if (this._vertexDeclaration) {
                code = code.replace("#define ADDITIONAL_VERTEX_DECLARATION", this._vertexDeclaration);
            }
            if (this._fragmentDeclaration) {
                code = code.replace("#define ADDITIONAL_FRAGMENT_DECLARATION", this._fragmentDeclaration);
            }
            const points = this._codeInjectionPoints?.[shaderType];
            if (!points) {
                return code;
            }
            let processorOptions: Nullable<_IProcessingOptions> = null;
            for (let pointName in points) {
                let injectedCode = "";
                for (const plugin of this._activePlugins) {
                    const shaderLanguage = this._material.shaderLanguage;
                    let customCode = plugin.getCustomCode(shaderType, shaderLanguage)?.[pointName];
                    if (!customCode) {
                        continue;
                    }
                    if (plugin.resolveIncludes) {
                        // This runs again when an effect prepares its sources again for a define fallback, and resolves the includes from the
                        // store as it is then: the includes the effect recorded, and its policy for a missing one, do not apply here.
                        if (processorOptions === null) {
                            processorOptions = {
                                defines: [], // not used by _ProcessIncludes
                                indexParameters: eventData.indexParameters,
                                isFragment: false,
                                shouldUseHighPrecisionShader: this._engine._shouldUseHighPrecisionShader,
                                processor: undefined as any, // not used by _ProcessIncludes
                                supportsUniformBuffers: this._engine.supportsUniformBuffers,
                                shadersRepository: ShaderStore.GetShadersRepository(shaderLanguage),
                                includesShadersStore: ShaderStore.GetIncludesShadersStore(shaderLanguage),
                                version: undefined as any, // not used by _ProcessIncludes
                                platformName: this._engine.shaderPlatformName,
                                processingContext: undefined as any, // not used by _ProcessIncludes
                                isNDCHalfZRange: this._engine.isNDCHalfZRange,
                                useReverseDepthBuffer: this._engine.useReverseDepthBuffer,
                                processCodeAfterIncludes: undefined as any, // not used by _ProcessIncludes
                            };
                        }
                        processorOptions.isFragment = shaderType === "fragment";
                        ProcessIncludes(customCode, processorOptions, (code) => (customCode = code));
                    }
                    injectedCode += customCode + "\n";
                }
                if (injectedCode.length > 0) {
                    if (pointName.charAt(0) === "!") {
                        // pointName is a regular expression
                        pointName = pointName.substring(1);

                        let regexFlags = "g";
                        if (pointName.charAt(0) === "!") {
                            // no flags
                            regexFlags = "";
                            pointName = pointName.substring(1);
                        } else {
                            // get the flag(s)
                            const matchOption = RxOption.exec(pointName);
                            if (matchOption && matchOption.length >= 2) {
                                regexFlags = matchOption[1];
                                pointName = pointName.substring(regexFlags.length + 1);
                            }
                        }

                        if (regexFlags.indexOf("g") < 0) {
                            // we force the "g" flag so that the regexp object is stateful!
                            regexFlags += "g";
                        }

                        const rx = new RegExp(pointName, regexFlags);
                        let match = rx.exec(code);
                        while (match !== null) {
                            const { index } = match;
                            const newCode = ReplaceRegExpSubstitutions(injectedCode, match);
                            code = code.substring(0, index) + newCode + code.substring(index + match[0].length);
                            rx.lastIndex = index + newCode.length;
                            match = rx.exec(code);
                        }
                    } else {
                        const fullPointName = "#define " + pointName;
                        code = code.replace(fullPointName, "\n" + injectedCode + "\n" + fullPointName);
                    }
                }
            }
            return code;
        };
    }
}

/**
 * Type for plugin material factories.
 */
export type PluginMaterialFactory = (material: Material) => Nullable<MaterialPluginBase>;

const Plugins: Array<[string, PluginMaterialFactory]> = [];
let Inited = false;
let MaterialObserver: Nullable<Observer<Material>> = null;
let _MaterialPluginManagerRegistered = false;

/**
 * Registers side effects for the material plugin manager.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterMaterialPluginManager(): void {
    if (_MaterialPluginManagerRegistered) {
        return;
    }
    _MaterialPluginManagerRegistered = true;

    EngineStore.OnEnginesDisposedObservable.add(() => {
        UnregisterAllMaterialPlugins();
    });
}

/**
 * Registers a new material plugin through a factory, or updates it. This makes the plugin available to all materials instantiated after its registration.
 * Register side effects for materialPlugin.
 * Safe to call multiple times; only the first call has an effect.
 * @param pluginName The plugin name
 * @param factory The factory function which allows to create the plugin
 */
export function RegisterMaterialPlugin(pluginName: string, factory: PluginMaterialFactory): void {
    if (!Inited) {
        MaterialObserver = Material.OnEventObservable.add((material: Material) => {
            for (const [, factory] of Plugins) {
                factory(material);
            }
        }, MaterialPluginEvent.Created);
        Inited = true;
    }
    const existing = Plugins.filter(([name, _factory]) => name === pluginName);
    if (existing.length > 0) {
        existing[0][1] = factory;
    } else {
        Plugins.push([pluginName, factory]);
    }
}

/**
 * Removes a material plugin from the list of global plugins.
 * @param pluginName The plugin name
 * @returns true if the plugin has been removed, else false
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export function UnregisterMaterialPlugin(pluginName: string): boolean {
    for (let i = 0; i < Plugins.length; ++i) {
        if (Plugins[i][0] === pluginName) {
            Plugins.splice(i, 1);
            if (Plugins.length === 0) {
                UnregisterAllMaterialPlugins();
            }
            return true;
        }
    }
    return false;
}

/**
 * Clear the list of global material plugins
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export function UnregisterAllMaterialPlugins(): void {
    Plugins.length = 0;
    Inited = false;
    Material.OnEventObservable.remove(MaterialObserver);
    MaterialObserver = null;
}

/**
 * Replace regex substitution patterns (e.g. $1, $2, etc.)
 * @param value The replacement string
 * @param match The regex match array
 * @returns Value having $X substitutions replaced with the equivalent `match[X]`
 */
function ReplaceRegExpSubstitutions(value: string, match: ReadonlyArray<string>): string {
    return value.replace(/\$(\d+)/g, (group0: string, group1: string): string => {
        const index = Number(group1);
        return index < match.length ? match[index] : "";
    });
}
