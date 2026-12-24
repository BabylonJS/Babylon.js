/**
 * @vitest-environment happy-dom
 */

import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { Observable } from "core/Misc/observable";
import { Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { DisposeOverrideManager, GetOverrideManager, GetOverrides, RemoveOverride } from "shared-ui-components/projects/overrideManager";

// The props of the transparency mode line, the one dropdown line labeled as such.
const Lines = vi.hoisted(() => ({ transparencyMode: undefined as undefined | { value: Nullable<number>; onChange: (value: Nullable<number>) => void } }));

vi.mock("shared-ui-components/fluent/hoc/propertyLines/dropdownPropertyLine", async (importOriginal) => {
    const original = await importOriginal<typeof import("shared-ui-components/fluent/hoc/propertyLines/dropdownPropertyLine")>();
    return {
        ...original,
        NumberDropdownPropertyLine: (props: { label: string; value: Nullable<number>; onChange: (value: Nullable<number>) => void }) => {
            if (props.label === "Transparency Mode") {
                Lines.transparencyMode = props;
            }
            return null;
        },
    };
});

vi.hoisted(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

import { MaterialTransparencyProperties } from "../../src/components/properties/materials/materialProperties";
import { PropertyContext, type PropertyChangeInfo } from "../../src/contexts/propertyContext";
import { CreateCaptureState, HandleCapturedPropertyChange } from "../../src/services/overrideCapture";

describe("MaterialTransparencyProperties", () => {
    let engine: NullEngine;
    let scene: Scene;
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
        Lines.transparencyMode = undefined;
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        DisposeOverrideManager(GetOverrideManager(scene));
        scene.dispose();
        engine.dispose();
    });

    const render = (material: Material, onPropertyChanged = new Observable<PropertyChangeInfo>()) => {
        act(() =>
            root.render(
                <FluentProvider theme={webLightTheme}>
                    <PropertyContext.Provider value={{ onPropertyChanged }}>
                        <MaterialTransparencyProperties material={material} />
                    </PropertyContext.Provider>
                </FluentProvider>
            )
        );
        if (!Lines.transparencyMode) {
            throw new Error("Expected the transparency mode line");
        }
        return Lines.transparencyMode;
    };

    it("shows an OpenPBR material without a transparency mode as unset, though its getter reads opaque", () => {
        const material = new OpenPBRMaterial("openpbr", scene);
        expect(material.transparencyMode).toBe(Material.MATERIAL_OPAQUE);

        expect(render(material).value).toBeNull();
    });

    it.each([
        ["an OpenPBR material", (scene: Scene) => new OpenPBRMaterial("openpbr", scene)],
        ["a StandardMaterial", (scene: Scene) => new StandardMaterial("standard", scene)],
    ])("sets and clears the transparency mode of %s", (_name, createMaterial) => {
        const material = createMaterial(scene);
        render(material);

        act(() => Lines.transparencyMode!.onChange(Material.MATERIAL_ALPHABLEND));
        expect(material.transparencyMode).toBe(Material.MATERIAL_ALPHABLEND);
        expect(Lines.transparencyMode!.value).toBe(Material.MATERIAL_ALPHABLEND);

        act(() => Lines.transparencyMode!.onChange(Material.MATERIAL_OPAQUE));
        expect(Lines.transparencyMode!.value).toBe(Material.MATERIAL_OPAQUE);

        // Cleared, the line shows the mode as unset again.
        act(() => Lines.transparencyMode!.onChange(null));
        expect(Lines.transparencyMode!.value).toBeNull();
    });

    describe("with override capture", () => {
        // Renders the line with its edits captured as overrides, as the override capture service does.
        const renderCaptured = (material: Material) => {
            GetOverrideManager(scene);
            const state = CreateCaptureState();
            const onPropertyChanged = new Observable<PropertyChangeInfo>();
            onPropertyChanged.add((change) => HandleCapturedPropertyChange(scene, state, change));
            return render(material, onPropertyChanged);
        };
        const transparencyOverride = () => GetOverrides(scene).find((entry) => entry.propertyPath === "transparencyMode");
        const revert = () => {
            const entry = transparencyOverride()!;
            expect(RemoveOverride(scene, entry.targetType, entry.targetName, entry.targetIndex, entry.propertyPath)).toBe(true);
        };

        it("captures clearing an OpenPBR transparency mode as unset, not opaque", () => {
            const material = new OpenPBRMaterial("openpbr", scene);
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            const line = renderCaptured(material);

            act(() => line.onChange(null));

            expect(transparencyOverride()?.value).toBeNull();
            // Reverting restores the blend mode it had.
            revert();
            expect(material.transparencyMode).toBe(Material.MATERIAL_ALPHABLEND);
        });

        it.each([
            ["opaque", Material.MATERIAL_OPAQUE],
            ["alpha blend", Material.MATERIAL_ALPHABLEND],
        ])("reverts the %s transparency mode set on an OpenPBR material to unset", (_name, mode) => {
            const material = new OpenPBRMaterial("openpbr", scene);
            material.geometryOpacity = 0.5;
            const line = renderCaptured(material);

            act(() => line.onChange(mode));
            expect(transparencyOverride()?.value).toBe(mode);

            revert();
            // Unset again, the geometry opacity makes it blend.
            expect(material._getExplicitTransparencyMode()).toBeNull();
            expect(material.needAlphaBlending()).toBe(true);
        });
    });
});
