// @vitest-environment happy-dom

import { act, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Observable } from "core/Misc/observable";

import { type ExplorerNodeDescription } from "../../src/components/explorer/explorerModel";
import { CreateExplorerPaneRegistration } from "../../src/services/panes/explorer/explorerPane";
import { CreateExplorerService } from "../../src/services/panes/explorer/explorerService";
import { type ISelectionService } from "../../src/services/selectionService";
import { type IShellService, type SidePaneDefinition } from "shared-ui-components/modularTool/services/shellService";

vi.hoisted(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

vi.mock("../../src/components/explorer/explorer", () => ({
    Explorer: ({ getNodes }: { getNodes: () => readonly ExplorerNodeDescription[] }) => {
        const roots = getNodes();
        const children = roots.flatMap((node) => node.getChildren?.() ?? []);
        return (
            <div data-root-names={roots.map((node) => node.getDisplayInfo().name).join(",")}>
                {children.map((node) => (
                    <span key={node.id}>{node.getDisplayInfo().name}</span>
                ))}
            </div>
        );
    },
}));

describe("Explorer pane", () => {
    const containers: HTMLElement[] = [];

    afterEach(() => {
        containers.forEach((container) => container.remove());
        containers.length = 0;
    });

    it("refreshes and cleans up node provider change observations", async () => {
        const providerChanged = new Observable<void>();
        const explorerService = CreateExplorerService();
        const parent = {};
        let childName = "First";
        const providerRegistration = explorerService.addNodeProvider({
            predicate: (entity): entity is object => entity === parent,
            getNodes: () => [{ id: "child", entity: {}, getDisplayInfo: () => ({ name: childName }) }],
            onChanged: providerChanged,
        });
        let PaneContent: ComponentType | undefined;
        const shellService = {
            addSidePane: (pane: SidePaneDefinition) => {
                PaneContent = pane.content;
                return { dispose: vi.fn() };
            },
        } as unknown as IShellService;
        const selectionChanged = new Observable<object>();
        const selectionService = {
            selectedEntity: null,
            onSelectedEntityChanged: selectionChanged,
        } as unknown as ISelectionService;

        CreateExplorerPaneRegistration(shellService, selectionService, {
            key: "Explorer",
            title: "Explorer",
            getRoots: () => [{ id: "root", entity: parent, label: "Root", getNodes: () => [] }],
            nodeProviders: explorerService.nodeProviders,
        });
        if (!PaneContent) {
            throw new Error("Expected the Explorer pane to be registered.");
        }

        const container = document.createElement("div");
        containers.push(container);
        const root = createRoot(container);
        await act(async () => root.render(<PaneContent />));
        expect(container.textContent).toBe("First");
        expect(providerChanged.hasObservers()).toBe(true);
        expect(providerChanged.observers).toHaveLength(1);

        childName = "Second";
        await act(async () => providerChanged.notifyObservers());
        expect(container.textContent).toBe("Second");
        expect(providerChanged.observers).toHaveLength(1);

        await act(async () => providerRegistration.dispose());
        expect(container.textContent).toBe("");
        expect(providerChanged.observers).toHaveLength(0);

        await act(async () => root.unmount());
        explorerService.dispose();
    });

    it("renders and removes additional roots when the root set changes", async () => {
        const rootsChanged = new Observable<void>();
        const firstRoot = {};
        const secondRoot = {};
        let roots = [{ id: "engine", entity: firstRoot, label: "Engine", getNodes: () => [{ id: "engine-child", getDisplayInfo: () => ({ name: "Engine Child" }) }] }];
        let PaneContent: ComponentType | undefined;
        const shellService = {
            addSidePane: (pane: SidePaneDefinition) => {
                PaneContent = pane.content;
                return { dispose: vi.fn() };
            },
        } as unknown as IShellService;
        const selectionService = {
            selectedEntity: null,
            onSelectedEntityChanged: new Observable<void>(),
        } as unknown as ISelectionService;

        CreateExplorerPaneRegistration(shellService, selectionService, {
            key: "Explorer",
            title: "Explorer",
            getRoots: () => roots,
            onRootsChanged: rootsChanged,
        });
        if (!PaneContent) {
            throw new Error("Expected the Explorer pane to be registered.");
        }

        const container = document.createElement("div");
        containers.push(container);
        const root = createRoot(container);
        await act(async () => root.render(<PaneContent />));
        expect(container.textContent).toBe("Engine Child");
        expect(container.firstElementChild?.getAttribute("data-root-names")).toBe("Engine");

        roots = [
            ...roots,
            { id: "audio-engine", entity: secondRoot, label: "Audio Engine", getNodes: () => [{ id: "audio-child", getDisplayInfo: () => ({ name: "Audio Child" }) }] },
        ];
        await act(async () => rootsChanged.notifyObservers());
        expect(container.textContent).toBe("Engine ChildAudio Child");
        expect(container.firstElementChild?.getAttribute("data-root-names")).toBe("Engine,Audio Engine");

        roots = roots.slice(0, 1);
        await act(async () => rootsChanged.notifyObservers());
        expect(container.textContent).toBe("Engine Child");
        expect(container.firstElementChild?.getAttribute("data-root-names")).toBe("Engine");

        await act(async () => root.unmount());
    });
});
