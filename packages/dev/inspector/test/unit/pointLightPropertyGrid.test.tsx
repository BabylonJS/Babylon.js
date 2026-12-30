import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { PointLight } from "core/Lights/pointLight";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { Observable } from "core/Misc/observable";
import { Scene } from "core/scene";

const textureLinks = vi.hoisted(() => [] as Array<{ label: string; texture: unknown; onSelectionChangedObservable?: unknown }>);

// Render the grid's own lines only: the shared sections need the whole inspector.
vi.mock("../../src/components/actionTabs/tabs/propertyGrids/lights/commonLightPropertyGridComponent", () => ({ CommonLightPropertyGridComponent: () => null }));
vi.mock("../../src/components/actionTabs/tabs/propertyGrids/lights/commonShadowLightPropertyGridComponent", () => ({ CommonShadowLightPropertyGridComponent: () => null }));
vi.mock("shared-ui-components/lines/lineContainerComponent", () => ({ LineContainerComponent: (props: { children: unknown }) => props.children }));
vi.mock("shared-ui-components/lines/color3LineComponent", () => ({ Color3LineComponent: () => null }));
vi.mock("shared-ui-components/lines/vector3LineComponent", () => ({ Vector3LineComponent: () => null }));
vi.mock("../../src/components/actionTabs/lines/textureLinkLineComponent", () => ({
    TextureLinkLineComponent: (props: { label: string; texture: unknown; onSelectionChangedObservable?: unknown }) => {
        textureLinks.push(props);
        return null;
    },
}));

import { PointLightPropertyGridComponent } from "../../src/components/actionTabs/tabs/propertyGrids/lights/pointLightPropertyGridComponent";
import { type GlobalState } from "../../src/components/globalState";
import { type LockObject } from "shared-ui-components/tabs/propertyGrids/lockObject";

describe("PointLightPropertyGridComponent", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        textureLinks.length = 0;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function render(light: PointLight, onSelectionChangedObservable: Observable<any>): void {
        renderToStaticMarkup(
            <PointLightPropertyGridComponent
                globalState={{} as GlobalState}
                light={light}
                lockObject={{} as LockObject}
                onSelectionChangedObservable={onSelectionChangedObservable}
            />
        );
    }

    it("links to the IES profile of a point light that has one, as the spot light grid does", () => {
        const onSelectionChangedObservable = new Observable<any>();
        const light = new PointLight("point", Vector3.Zero(), scene);

        render(light, onSelectionChangedObservable);
        expect(textureLinks).toEqual([]);

        const profile = new Texture(null, scene);
        light.iesProfileTexture = profile;
        render(light, onSelectionChangedObservable);
        expect(textureLinks).toEqual([{ label: "IES Profile", texture: profile, onSelectionChangedObservable }]);
    });
});
