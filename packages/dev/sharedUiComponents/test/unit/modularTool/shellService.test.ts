import { describe, expect, it } from "vitest";

import { _CanUndockSidePaneContainer, type SidePaneDefinition } from "../../../src/modularTool/services/shellService";

const Pane = (key: string, allowUndock?: boolean): SidePaneDefinition => ({
    key,
    title: "Test",
    icon: () => null,
    content: () => null,
    horizontalLocation: "right",
    verticalLocation: "top",
    allowUndock,
});

describe("SidePaneDefinition.allowUndock", () => {
    it("defaults to allowing undocking", () => {
        expect(_CanUndockSidePaneContainer([Pane("default")])).toBe(true);
    });

    it("can disable undocking for a pane", () => {
        expect(_CanUndockSidePaneContainer([Pane("fixed", false)])).toBe(false);
    });

    it("allows mixed top and bottom panes to keep the restrictive container docked", () => {
        const panes = [Pane("top"), { ...Pane("bottom", false), verticalLocation: "bottom" as const }];
        expect(_CanUndockSidePaneContainer(panes)).toBe(false);
    });
});
