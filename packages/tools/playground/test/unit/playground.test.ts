import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@dev/core", async () => {
    const { Observable } = await import("core/Misc/observable");
    return { Observable };
});
vi.mock("../../src/scss/main.scss", () => ({}));
vi.mock("../../src/components/editor/monacoComponent", () => ({ MonacoComponent: () => null }));
vi.mock("../../src/components/rendererComponent", () => ({ RenderingComponent: () => null }));
vi.mock("../../src/components/headerComponent", () => ({ HeaderComponent: () => null }));
vi.mock("../../src/components/footerComponent", () => ({ FooterComponent: () => null }));
vi.mock("../../src/components/errorDisplayComponent", () => ({ ErrorDisplayComponent: () => null }));
vi.mock("../../src/components/waitRingComponent", () => ({ WaitRingComponent: () => null }));
vi.mock("../../src/components/examplesComponent", () => ({ ExamplesComponent: () => null }));
vi.mock("../../src/components/qrCodeComponent", () => ({ QRCodeComponent: () => null }));
vi.mock("../../src/components/metadataComponent", () => ({ MetadataComponent: () => null }));
vi.mock("../../src/components/hamburgerMenu", () => ({ HamburgerMenuComponent: () => null }));
vi.mock("../../src/components/engineSwitchDialog", () => ({ EngineSwitchDialog: () => null }));
vi.mock("../../src/tools/saveManager", () => ({ SaveManager: class {} }));
vi.mock("../../src/tools/loadManager", () => ({ LoadManager: class {} }));
vi.mock("../../src/tools/shortcutManager", () => ({ ShortcutManager: class {} }));
vi.mock("../../src/tools/localSession", () => ({
    GetLocalSession: () => null,
    RemoveLocalSession: vi.fn(),
}));
vi.mock("../../src/tools/utilities", () => ({
    Utilities: {
        CheckSafeMode: vi.fn(),
        ReadBoolFromStore: vi.fn(() => false),
        ReadStringFromStore: vi.fn((_key: string, defaultValue: string) => defaultValue),
        StoreBoolToStore: vi.fn(),
    },
}));

import { Playground } from "../../src/playground";
import { RenderingComponent } from "../../src/components/rendererComponent";
import { WaitRingComponent } from "../../src/components/waitRingComponent";
import { ErrorDisplayComponent } from "../../src/components/errorDisplayComponent";
import { FooterComponent } from "../../src/components/footerComponent";
import { RuntimeMode } from "../../src/globalState";

function findElementById(node: ReactNode, id: string): ReactElement<{ id?: string; className?: string; children?: ReactNode }> | null {
    if (!isValidElement<{ id?: string; className?: string; children?: ReactNode }>(node)) {
        return null;
    }
    if (node.props.id === id) {
        return node;
    }
    for (const child of Children.toArray(node.props.children)) {
        const found = findElementById(child, id);
        if (found) {
            return found;
        }
    }
    return null;
}

describe("Playground layout isolation", () => {
    beforeEach(() => {
        Object.defineProperty(globalThis, "window", {
            value: {
                addEventListener: vi.fn(),
                innerWidth: 390,
                innerHeight: 844,
                location: { href: "http://localhost/full.html", search: "", hash: "" },
            },
            configurable: true,
        });
        Object.defineProperty(globalThis, "document", {
            value: {
                documentElement: { style: { setProperty: vi.fn() } },
                body: { className: "" },
            },
            configurable: true,
        });
        Object.defineProperty(globalThis, "location", {
            value: { href: "http://localhost/full.html", search: "", hash: "" },
            configurable: true,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("isolates RenderingComponent inside #canvasZone in RuntimeMode.Full so inline Inspector mounting cannot detach sibling React nodes", () => {
        const pg = new Playground({ runtimeMode: RuntimeMode.Full, version: "", bundles: [] });
        const tree = pg.render();
        const root = findElementById(tree, "pg-root-full");
        expect(root).not.toBeNull();

        const canvasZone = findElementById(root, "canvasZone");
        expect(canvasZone).not.toBeNull();
        expect(canvasZone!.props.className).toBe("canvasZone");

        // #canvasZone must contain only RenderingComponent so parentElement.replaceChildren() cannot remove WaitRingComponent/ErrorDisplayComponent.
        const canvasZoneChildren = Children.toArray(canvasZone!.props.children);
        expect(canvasZoneChildren).toHaveLength(1);
        expect(isValidElement(canvasZoneChildren[0]) && canvasZoneChildren[0].type).toBe(RenderingComponent);

        const rootChildren = Children.toArray(root!.props.children);
        expect(rootChildren.some((c) => isValidElement(c) && c.type === WaitRingComponent)).toBe(true);
        expect(rootChildren.some((c) => isValidElement(c) && c.type === ErrorDisplayComponent)).toBe(true);
    });

    it("isolates RenderingComponent inside #canvasZone in RuntimeMode.Frame away from Footer, ErrorDisplay, and WaitRing", () => {
        const pg = new Playground({ runtimeMode: RuntimeMode.Frame, version: "", bundles: [] });
        const tree = pg.render();
        const root = findElementById(tree, "pg-root-frame");
        expect(root).not.toBeNull();

        const canvasZone = findElementById(root, "canvasZone");
        expect(canvasZone).not.toBeNull();
        expect(canvasZone!.props.className).toBe("canvasZone");

        const canvasZoneChildren = Children.toArray(canvasZone!.props.children);
        expect(canvasZoneChildren).toHaveLength(1);
        expect(isValidElement(canvasZoneChildren[0]) && canvasZoneChildren[0].type).toBe(RenderingComponent);

        const rootChildren = Children.toArray(root!.props.children);
        expect(rootChildren.some((c) => isValidElement(c) && c.type === FooterComponent)).toBe(true);
        expect(rootChildren.some((c) => isValidElement(c) && c.type === WaitRingComponent)).toBe(true);
        expect(rootChildren.some((c) => isValidElement(c) && c.type === ErrorDisplayComponent)).toBe(true);
    });
});
