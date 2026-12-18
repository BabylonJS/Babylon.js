/**
 * @vitest-environment happy-dom
 */

import {
    type EngineContext,
    type Material,
    type Mesh,
    type RenderingContext,
    type SceneContext,
    type Sprite2DLayer,
    type SpriteRenderer,
    type SurfaceContext,
    type TextLayer,
    type TextRenderer,
    type Texture2D,
} from "@babylonjs/lite";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act, Children, isValidElement, type Context, type FunctionComponent, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({ matches: false }))
    );
});

import { Observable } from "core/Misc/observable";
import { type IReactContextService, type ReactContextHandle } from "shared-ui-components/modularTool/services/reactContextService";
import { type ISettingsStore, type SettingDescriptor } from "shared-ui-components/modularTool/services/settingsStore";
import { BoundProperty, ComputedProperty, DerivedProperty } from "../../src/components/properties/boundProperty";
import { WatcherContext } from "../../src/contexts/watcherContext";
import { EngineContextIdentity, type IEngineContext } from "../../src/lite/engineContext";
import { type ISceneResourceIndexService, SceneResourceIndexServiceIdentity } from "../../src/lite/services/panes/scene/sceneResourceIndexService";
import { EnginePropertiesServiceDefinition } from "../../src/lite/services/panes/properties/enginePropertiesService";
import { MaterialPropertiesServiceDefinition } from "../../src/lite/services/panes/properties/materialPropertiesService";
import { RenderingContextPropertiesServiceDefinition } from "../../src/lite/services/panes/properties/renderingContextPropertiesService";
import { SpriteLayerPropertiesServiceDefinition } from "../../src/lite/services/panes/properties/spriteLayerPropertiesService";
import { TextLayerPropertiesServiceDefinition } from "../../src/lite/services/panes/properties/textLayerPropertiesService";
import { TexturePropertiesServiceDefinition } from "../../src/lite/services/panes/properties/texturePropertiesService";
import { type IPropertiesService, PropertiesServiceIdentity } from "../../src/services/panes/properties/propertiesService";
import { SelectionServiceIdentity } from "../../src/services/selectionService";
import { TextureEditorServiceDefinition, TextureEditorServiceIdentity } from "../../src/services/textureEditor/textureEditorService";
import { MakeWatcherServiceDefinitions } from "../../src/services/watcherService";

type RegisteredContent = Parameters<IPropertiesService["addSectionContent"]>[0];

class TestSettingsStore implements ISettingsStore {
    private readonly _onChanged = new Observable<string>();
    private readonly _values = new Map<string, unknown>();

    public get onChanged() {
        return this._onChanged;
    }

    public readSetting<T>(descriptor: SettingDescriptor<T>): T {
        return this._values.has(descriptor.key) ? (this._values.get(descriptor.key) as T) : descriptor.defaultValue;
    }

    public writeSetting<T>(descriptor: SettingDescriptor<T>, value: T): void {
        this._values.set(descriptor.key, value);
        this._onChanged.notifyObservers(descriptor.key);
    }
}

class TestReactContextService implements IReactContextService {
    public addContext<T>(_provider: Context<T>["Provider"], _initialValue: T): ReactContextHandle<T> {
        return {
            updateValue: () => {},
            dispose: () => {},
        };
    }
}

function GetNormalizedText(container: HTMLElement): string {
    return container.textContent?.replace(/\s/g, "") ?? "";
}

describe("Babylon Lite properties services", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("registers applicable content for every non-mesh Explorer entity", () => {
        const material = {
            name: "Material",
            _buildGroup: { _materialFamily: "standard" },
            _uboVersion: 0,
        } as unknown as Material;
        const scene = {
            _kind: "scene",
            meshes: [{ material } as Mesh],
            lights: [],
            animationGroups: [],
            shadowGenerators: [],
            fixedDeltaMs: 0,
        } as unknown as SceneContext;
        Object.preventExtensions(scene);
        const textLayer = {
            data: {
                runs: [
                    {
                        glyphs: [{}, {}],
                    },
                ],
            },
            positionPx: { x: 10, y: 20 },
            rotationRad: 0,
            scale: 1,
            order: 0,
            opacity: 1,
            coverageGamma: 2,
            visible: true,
        } as unknown as TextLayer;
        const textRenderer = { _kind: "text-renderer", layers: [textLayer] } as unknown as TextRenderer;
        const spriteLayer = {
            atlas: {
                frames: [{}, {}],
                textureSizePx: [16, 8],
                premultipliedAlpha: false,
            },
            depth: "none",
            blendMode: "alpha",
            count: 2,
            opacity: 0.75,
            visible: true,
            order: 5,
            view: {
                positionPx: [10, 20],
                zoom: 1,
                rotation: 0,
            },
            pivot: [0.5, 0.5],
            layerZ: 0.5,
        } as unknown as Sprite2DLayer;
        const spriteRenderer = { _kind: "sprite-renderer", layers: [spriteLayer] } as unknown as SpriteRenderer;
        const auxiliarySurface = {
            canvas: { width: 320, height: 200 },
            format: "bgra8unorm",
            msaaSamples: 4,
            maxDevicePixelRatio: 2,
            _renderingContexts: [textRenderer, spriteRenderer],
        } as unknown as SurfaceContext;
        const engine = {
            surfaces: [] as unknown as EngineContext["surfaces"],
            canvas: { width: 640, height: 480 },
            format: "bgra8unorm",
            msaaSamples: 4,
            maxDevicePixelRatio: Infinity,
            drawCallCount: 3,
            gpuFrameTimeMs: 1.5,
            useHighPrecisionMatrix: false,
            useFloatingOrigin: false,
            _renderingContexts: [scene],
        } as unknown as EngineContext;
        (engine as { surfaces: readonly SurfaceContext[] }).surfaces = [engine, auxiliarySurface];

        const texture = {
            texture: {},
            view: {},
            sampler: {},
            width: 16,
            height: 8,
            invertY: true,
        } as unknown as Texture2D;
        const registrations = new Map<string, RegisteredContent>();
        const disposals: ReturnType<typeof vi.fn>[] = [];
        const propertiesService = {
            addSectionContent: vi.fn((content: RegisteredContent) => {
                registrations.set(content.key, content);
                const dispose = vi.fn();
                disposals.push(dispose);
                return { dispose };
            }),
        } as unknown as IPropertiesService;
        const engineContext = { engine } as IEngineContext;
        const materialResourceIndexService = {
            getMaterialRecord: (candidate: Material) => (candidate === material ? { source: material, scenes: [scene] } : undefined),
            getTextureRecord: (candidate: object) => (candidate === texture ? { entity: texture } : undefined),
        } as unknown as ISceneResourceIndexService;
        const textureEditorService = TextureEditorServiceDefinition.factory();

        const services = [
            EnginePropertiesServiceDefinition.factory(propertiesService, engineContext),
            RenderingContextPropertiesServiceDefinition.factory(propertiesService, engineContext),
            MaterialPropertiesServiceDefinition.factory(propertiesService, materialResourceIndexService, undefined!),
            TexturePropertiesServiceDefinition.factory(propertiesService, materialResourceIndexService, undefined!, engineContext, textureEditorService),
            TextLayerPropertiesServiceDefinition.factory(propertiesService, engineContext),
            SpriteLayerPropertiesServiceDefinition.factory(propertiesService, engineContext),
        ];

        expect(EnginePropertiesServiceDefinition.consumes).toEqual([PropertiesServiceIdentity, EngineContextIdentity]);
        expect(RenderingContextPropertiesServiceDefinition.consumes).toEqual([PropertiesServiceIdentity, EngineContextIdentity]);
        expect(MaterialPropertiesServiceDefinition.consumes).toEqual([PropertiesServiceIdentity, SceneResourceIndexServiceIdentity, SelectionServiceIdentity]);
        expect(TexturePropertiesServiceDefinition.consumes).toEqual([
            PropertiesServiceIdentity,
            SceneResourceIndexServiceIdentity,
            SelectionServiceIdentity,
            EngineContextIdentity,
            TextureEditorServiceIdentity,
        ]);
        expect(TextLayerPropertiesServiceDefinition.consumes).toEqual([PropertiesServiceIdentity, EngineContextIdentity]);
        expect(SpriteLayerPropertiesServiceDefinition.consumes).toEqual([PropertiesServiceIdentity, EngineContextIdentity]);
        expect(registrations.size).toBe(13);

        expect(registrations.get("Babylon Lite Engine Properties")?.predicate(engine)).toBe(true);
        expect(registrations.get("Babylon Lite Engine Properties")?.predicate(auxiliarySurface)).toBe(false);
        expect(registrations.get("Babylon Lite Surface Properties")?.predicate(auxiliarySurface)).toBe(true);
        expect(registrations.get("Babylon Lite Surface Properties")?.predicate(engine)).toBe(false);
        expect(registrations.get("Babylon Lite Scene Properties")?.predicate(scene)).toBe(true);
        expect(registrations.get("Babylon Lite Text Renderer Properties")?.predicate(textRenderer)).toBe(true);
        expect(registrations.get("Babylon Lite Sprite Renderer Properties")?.predicate(spriteRenderer)).toBe(true);
        expect(registrations.get("Babylon Lite standard Material Properties")?.predicate(material)).toBe(true);
        expect(registrations.get("Babylon Lite Texture Properties")?.predicate(texture)).toBe(true);
        const textureContent = registrations.get("Babylon Lite Texture Properties")!.content;
        expect(textureContent.map(({ section }) => section)).toEqual(["Preview", "General"]);
        const texturePreview = textureContent[0].component({ context: texture });
        if (!isValidElement<{ textureEditor: unknown }>(texturePreview)) {
            throw new Error("Expected the texture preview property provider to render a component.");
        }
        expect(texturePreview.props.textureEditor).toBe(textureEditorService.component);
        expect(registrations.get("Babylon Lite Text Layer Properties")?.predicate(textLayer)).toBe(true);
        expect(registrations.get("Babylon Lite Sprite Layer Properties")?.predicate(spriteLayer)).toBe(true);

        const sceneContent = registrations.get("Babylon Lite Scene Properties")?.content[0];
        const sceneElement = sceneContent?.component({ context: scene });
        if (!isValidElement<{ scene: SceneContext }>(sceneElement) || typeof sceneElement.type !== "function") {
            throw new Error("Expected the scene property provider to render a function component.");
        }
        const sceneProperties = (sceneElement.type as FunctionComponent<{ scene: SceneContext }>)(sceneElement.props);
        expect("name" in scene).toBe(false);
        if (!isValidElement<{ children?: ReactNode }>(sceneProperties)) {
            throw new Error("Expected the scene properties component to render property lines.");
        }
        const sceneBoundProperties = Children.toArray(sceneProperties.props.children).filter(
            (child): child is ReactElement<{ propertyKey: string; target: object; defaultValue?: string; ignoreNullable?: boolean }> =>
                isValidElement(child) && child.type === BoundProperty
        );
        expect(sceneBoundProperties.map((property) => property.props.propertyKey)).toEqual(["name", "fixedDeltaMs"]);
        expect(sceneBoundProperties[0].props).toMatchObject({ target: scene, defaultValue: "", ignoreNullable: true });

        const textLayerContent = registrations.get("Babylon Lite Text Layer Properties")?.content[0];
        const textLayerElement = textLayerContent?.component({ context: textLayer });
        if (!isValidElement<{ layer: TextLayer }>(textLayerElement) || typeof textLayerElement.type !== "function") {
            throw new Error("Expected the text layer property provider to render a function component.");
        }
        const textLayerProperties = (textLayerElement.type as FunctionComponent<{ layer: TextLayer }>)(textLayerElement.props);
        if (!isValidElement<{ children?: ReactNode }>(textLayerProperties)) {
            throw new Error("Expected the text layer properties component to render property lines.");
        }
        const boundProperties = Children.toArray(textLayerProperties.props.children).filter(
            (child): child is ReactElement<{ propertyKey: string; target: object; propertyPath?: string }> => isValidElement(child) && child.type === BoundProperty
        );
        expect(boundProperties.map((property) => property.props.propertyKey)).toEqual(["visible", "rotationRad", "scale", "order", "opacity", "coverageGamma"]);
        expect(boundProperties[4].props).toMatchObject({ target: textLayer, min: 0, max: 1 });
        const textLayerChildren = Children.toArray(textLayerProperties.props.children);
        const textLayerName = textLayerChildren.find(
            (child): child is ReactElement<{ getValue: (target: TextLayer) => string }> => isValidElement(child) && child.type === ComputedProperty
        );
        expect(textLayerName?.props.getValue(textLayer)).toBe("Text Layer 1");
        const textDerivedProperties = textLayerChildren.filter(
            (
                child
            ): child is ReactElement<{
                getValue: (target: TextLayer) => number;
                setValue: (target: TextLayer, value: number) => void;
                propertyPath: string;
                getPropertyOwner: (target: TextLayer) => object;
                propertyKey: PropertyKey;
            }> => isValidElement(child) && child.type === DerivedProperty
        );
        expect(textDerivedProperties).toHaveLength(2);
        expect(textDerivedProperties.map((property) => property.props.propertyPath)).toEqual(["positionPx.x", "positionPx.y"]);

        const spriteLayerContent = registrations.get("Babylon Lite Sprite Layer Properties")?.content[0];
        const spriteLayerElement = spriteLayerContent?.component({ context: spriteLayer });
        if (!isValidElement<{ layer: Sprite2DLayer }>(spriteLayerElement) || typeof spriteLayerElement.type !== "function") {
            throw new Error("Expected the sprite layer property provider to render a function component.");
        }
        const spriteLayerProperties = (spriteLayerElement.type as FunctionComponent<{ layer: Sprite2DLayer }>)(spriteLayerElement.props);
        if (!isValidElement<{ children?: ReactNode }>(spriteLayerProperties)) {
            throw new Error("Expected the sprite layer properties component to render property lines.");
        }
        const spriteBoundProperties = Children.toArray(spriteLayerProperties.props.children).filter(
            (child): child is ReactElement<{ propertyKey: string | number; target: object; propertyPath?: string }> => isValidElement(child) && child.type === BoundProperty
        );
        expect(spriteBoundProperties.map((property) => property.props.propertyKey)).toEqual(["visible", "order", "opacity"]);
        const spriteLayerChildren = Children.toArray(spriteLayerProperties.props.children);
        const spriteLayerName = spriteLayerChildren.find(
            (child): child is ReactElement<{ getValue: (target: Sprite2DLayer) => string }> => isValidElement(child) && child.type === ComputedProperty
        );
        expect(spriteLayerName?.props.getValue(spriteLayer)).toBe("Sprite Layer 1");
        const sharedSpriteRenderer = { _kind: "sprite-renderer", layers: [spriteLayer] } as unknown as SpriteRenderer;
        (engine._renderingContexts as RenderingContext[]).push(sharedSpriteRenderer);
        expect(spriteLayerName?.props.getValue(spriteLayer)).toBe("Sprite Layer");
        (engine._renderingContexts as RenderingContext[]).pop();
        const spriteDerivedProperties = spriteLayerChildren.filter(
            (
                child
            ): child is ReactElement<{
                getValue: (target: Sprite2DLayer) => number;
                setValue: (target: Sprite2DLayer, value: number) => void;
                validator?: (value: number) => boolean;
            }> => isValidElement(child) && child.type === DerivedProperty
        );
        expect(spriteDerivedProperties).toHaveLength(6);
        expect(spriteDerivedProperties[2].props.validator?.(0)).toBe(false);
        expect(spriteDerivedProperties[2].props.validator?.(-1)).toBe(true);

        const settingsStore = new TestSettingsStore();
        const watcher = MakeWatcherServiceDefinitions({ defaultSettings: { mode: "manual" } }).watcherServiceDefinition.factory(settingsStore, new TestReactContextService());
        const writeBackContainer = document.createElement("div");
        document.body.appendChild(writeBackContainer);
        const writeBackRoot = createRoot(writeBackContainer);
        act(() =>
            writeBackRoot.render(
                <FluentProvider theme={webLightTheme}>
                    <WatcherContext.Provider value={watcher}>
                        {textDerivedProperties[0]}
                        {spriteDerivedProperties[0]}
                        {spriteDerivedProperties[4]}
                    </WatcherContext.Provider>
                </FluentProvider>
            )
        );
        const inputs = writeBackContainer.querySelectorAll("input");
        expect([...inputs].map((input) => input.value)).toEqual(["10", "10", "0.5"]);
        const originalTextPosition = textLayer.positionPx;
        const originalView = spriteLayer.view;
        const originalPivot = spriteLayer.pivot;
        textLayer.positionPx = { x: 25, y: 35 };
        spriteLayer.view = {
            positionPx: [30, 40],
            zoom: 2,
            rotation: 1,
        };
        spriteLayer.pivot = [0.25, 0.75];
        act(() => watcher.refresh());
        expect([...inputs].map((input) => input.value)).toEqual(["25", "30", "0.25"]);
        const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (!setInputValue) {
            throw new Error("Expected the native input value setter.");
        }
        act(() => {
            inputs[0].focus();
            setInputValue.call(inputs[0], "42");
            inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => {
            inputs[0].blur();
            inputs[1].focus();
            setInputValue.call(inputs[1], "48");
            inputs[1].dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => {
            inputs[1].blur();
            inputs[2].focus();
            setInputValue.call(inputs[2], "0.4");
            inputs[2].dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => {
            inputs[2].blur();
        });
        expect(textLayer.positionPx.x).toBe(42);
        expect(spriteLayer.view.positionPx[0]).toBe(48);
        expect(spriteLayer.pivot[0]).toBe(0.4);
        expect(originalTextPosition.x).toBe(10);
        expect(originalView.positionPx[0]).toBe(10);
        expect(originalPivot[0]).toBe(0.5);
        act(() => writeBackRoot.unmount());
        writeBackContainer.remove();
        watcher.dispose?.();

        const unregisteredScene = { ...scene } as RenderingContext;
        const legacyUtilityLayer = { _kind: "utility-layer" } as RenderingContext;
        (engine._renderingContexts as RenderingContext[]).push(legacyUtilityLayer);
        expect(registrations.get("Babylon Lite Scene Properties")?.predicate(unregisteredScene)).toBe(false);
        expect(registrations.get("Babylon Lite Scene Properties")?.predicate(legacyUtilityLayer)).toBe(false);
        expect(registrations.get("Babylon Lite Unknown Material Properties")?.predicate({ name: "Not a material" })).toBe(false);
        expect(registrations.get("Babylon Lite Texture Properties")?.predicate({ width: 16, height: 8 })).toBe(false);
        expect(registrations.get("Babylon Lite Text Layer Properties")?.predicate({ ...textLayer })).toBe(false);
        expect(registrations.get("Babylon Lite Sprite Layer Properties")?.predicate({ ...spriteLayer })).toBe(false);

        services.forEach((service) => service?.dispose?.());
        expect(disposals).toHaveLength(13);
        disposals.forEach((dispose) => expect(dispose).toHaveBeenCalledOnce());
    });

    it("updates computed counts and dimensions in manual and polling watch modes", () => {
        vi.useFakeTimers();
        const sceneMeshes: Mesh[] = [];
        const scene = {
            _kind: "scene",
            meshes: sceneMeshes,
            lights: [],
            animationGroups: [],
            shadowGenerators: [],
            fixedDeltaMs: 0,
        } as unknown as SceneContext;
        const rendererLayers: TextLayer[] = [];
        const textRenderer = { _kind: "text-renderer", layers: rendererLayers } as unknown as TextRenderer;
        const textLayerRuns = [
            {
                glyphs: [{}, {}],
            },
        ];
        const textLayer = {
            data: { runs: textLayerRuns },
            positionPx: { x: 0, y: 0 },
        } as unknown as TextLayer;
        const auxiliarySurface = {
            canvas: { width: 320, height: 200 },
            format: "bgra8unorm",
            msaaSamples: 4,
            maxDevicePixelRatio: 2,
            _renderingContexts: [textRenderer],
        } as unknown as SurfaceContext;
        const surfaces: SurfaceContext[] = [];
        const engine = {
            surfaces,
            canvas: { width: 640, height: 480 },
            format: "bgra8unorm",
            msaaSamples: 4,
            maxDevicePixelRatio: Infinity,
            drawCallCount: 3,
            gpuFrameTimeMs: 1.5,
            useHighPrecisionMatrix: false,
            useFloatingOrigin: false,
            _renderingContexts: [scene],
        } as unknown as EngineContext;
        surfaces.push(engine, auxiliarySurface);

        const registrations = new Map<string, RegisteredContent>();
        const propertiesService = {
            addSectionContent: vi.fn((content: RegisteredContent) => {
                registrations.set(content.key, content);
                return { dispose: () => {} };
            }),
        } as unknown as IPropertiesService;
        const engineContext = { engine } as IEngineContext;
        const services = [
            EnginePropertiesServiceDefinition.factory(propertiesService, engineContext),
            RenderingContextPropertiesServiceDefinition.factory(propertiesService, engineContext),
            TextLayerPropertiesServiceDefinition.factory(propertiesService, engineContext),
        ];
        const settingsStore = new TestSettingsStore();
        const watcherDefinitions = MakeWatcherServiceDefinitions({ defaultSettings: { mode: "manual" } });
        const watcher = watcherDefinitions.watcherServiceDefinition.factory(settingsStore, new TestReactContextService());
        const watcherSettingsDescriptor: SettingDescriptor<{ mode: "intercept" } | { mode: "polling"; interval: number } | { mode: "manual" }> = {
            key: "WatcherSettings",
            defaultValue: { mode: "manual" },
        };
        const content = [
            registrations.get("Babylon Lite Engine Properties")!.content[0].component({ context: engine }),
            registrations.get("Babylon Lite Surface Properties")!.content[0].component({ context: auxiliarySurface }),
            registrations.get("Babylon Lite Scene Properties")!.content[0].component({ context: scene }),
            registrations.get("Babylon Lite Text Renderer Properties")!.content[0].component({ context: textRenderer }),
            registrations.get("Babylon Lite Text Layer Properties")!.content[0].component({ context: textLayer }),
        ];
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        act(() =>
            root.render(
                <FluentProvider theme={webLightTheme}>
                    <WatcherContext.Provider value={watcher}>
                        {content.map((item, index) => (
                            <div key={index}>{item}</div>
                        ))}
                    </WatcherContext.Provider>
                </FluentProvider>
            )
        );
        expect(GetNormalizedText(container)).toContain("SurfaceCount2");
        expect(GetNormalizedText(container)).toContain("CanvasWidth320px");
        expect(GetNormalizedText(container)).toContain("MeshCount0");
        expect(GetNormalizedText(container)).toContain("LayerCount0");
        expect(GetNormalizedText(container)).toContain("RunCount1");
        expect(GetNormalizedText(container)).toContain("GlyphCount2");

        surfaces.push({ _renderingContexts: [] } as unknown as SurfaceContext);
        auxiliarySurface.canvas.width = 640;
        sceneMeshes.push({} as Mesh);
        rendererLayers.push({} as TextLayer);
        textLayerRuns[0].glyphs.push({});
        textLayerRuns.push({ glyphs: [{}, {}] });
        act(() => watcher.refresh());
        expect(GetNormalizedText(container)).toContain("SurfaceCount3");
        expect(GetNormalizedText(container)).toContain("CanvasWidth640px");
        expect(GetNormalizedText(container)).toContain("MeshCount1");
        expect(GetNormalizedText(container)).toContain("LayerCount1");
        expect(GetNormalizedText(container)).toContain("RunCount2");
        expect(GetNormalizedText(container)).toContain("GlyphCount5");

        act(() => settingsStore.writeSetting(watcherSettingsDescriptor, { mode: "polling", interval: 100 }));
        surfaces.push({ _renderingContexts: [] } as unknown as SurfaceContext);
        auxiliarySurface.canvas.width = 800;
        sceneMeshes.push({} as Mesh);
        rendererLayers.push({} as TextLayer);
        textLayerRuns[1].glyphs.push({});
        textLayerRuns.push({ glyphs: [{}] });
        act(() => vi.advanceTimersByTime(99));
        expect(GetNormalizedText(container)).toContain("SurfaceCount3");
        expect(GetNormalizedText(container)).toContain("CanvasWidth640px");
        expect(GetNormalizedText(container)).toContain("MeshCount1");
        expect(GetNormalizedText(container)).toContain("LayerCount1");
        expect(GetNormalizedText(container)).toContain("RunCount2");
        expect(GetNormalizedText(container)).toContain("GlyphCount5");

        act(() => vi.advanceTimersByTime(1));
        expect(GetNormalizedText(container)).toContain("SurfaceCount4");
        expect(GetNormalizedText(container)).toContain("CanvasWidth800px");
        expect(GetNormalizedText(container)).toContain("MeshCount2");
        expect(GetNormalizedText(container)).toContain("LayerCount2");
        expect(GetNormalizedText(container)).toContain("RunCount3");
        expect(GetNormalizedText(container)).toContain("GlyphCount7");

        act(() => root.unmount());
        container.remove();
        watcher.dispose?.();
        services.forEach((service) => service?.dispose?.());
    });
});
