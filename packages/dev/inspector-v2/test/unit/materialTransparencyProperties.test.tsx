/**
 * @vitest-environment happy-dom
 */

import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";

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
        scene.dispose();
        engine.dispose();
    });

    const render = (material: Material) => {
        act(() =>
            root.render(
                <FluentProvider theme={webLightTheme}>
                    <MaterialTransparencyProperties material={material} />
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
});
