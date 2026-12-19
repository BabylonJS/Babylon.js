import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({ matches: false }))
    );
});

import { Observable } from "core/Misc/observable";
import { SettingsStoreContext } from "shared-ui-components/modularTool/contexts/settingsContext";
import { type ISettingsStore, type SettingDescriptor } from "shared-ui-components/modularTool/services/settingsStore";
import { MakeShellServiceDefinition, ShellContainerName } from "shared-ui-components/modularTool/services/shellService";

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

describe("ShellService", () => {
    afterAll(() => {
        vi.unstubAllGlobals();
    });

    it("renders compact shell controls for a single pane without toolbar items", () => {
        const shellService = MakeShellServiceDefinition({ toolbarMode: "compact" }).factory();
        shellService.addSidePane({
            key: "Explorer",
            title: "Explorer",
            icon: () => null,
            content: () => null,
            horizontalLocation: "left",
            verticalLocation: "top",
        });

        const markup = renderToStaticMarkup(createElement(SettingsStoreContext.Provider, { value: new TestSettingsStore() }, createElement(shellService.rootComponent)));

        expect(markup).toContain("fui-SplitButton");
        expect(markup).toContain('aria-label="Hide Side Pane"');
        expect(markup).toContain('aria-label="Left side pane options"');
    });

    it("drives pane width via CSS custom properties so container queries can clamp and stack panes", () => {
        const shellService = MakeShellServiceDefinition({ toolbarMode: "compact" }).factory();
        shellService.addSidePane({
            key: "Explorer",
            title: "Explorer",
            icon: () => null,
            content: () => null,
            horizontalLocation: "left",
            verticalLocation: "top",
        });

        const singlePaneMarkup = renderToStaticMarkup(createElement(SettingsStoreContext.Provider, { value: new TestSettingsStore() }, createElement(shellService.rootComponent)));

        expect(singlePaneMarkup).toContain("--shell-pane-width:var(--shell-pane-width-override, clamp(");
        expect(singlePaneMarkup).toContain("--shell-compact-pane-max-width:44cqw");

        shellService.addSidePane({
            key: "Properties",
            title: "Properties",
            icon: () => null,
            content: () => null,
            horizontalLocation: "right",
            verticalLocation: "top",
        });

        const dualPaneMarkup = renderToStaticMarkup(createElement(SettingsStoreContext.Provider, { value: new TestSettingsStore() }, createElement(shellService.rootComponent)));

        expect(dualPaneMarkup).toContain("--shell-compact-pane-max-width:33cqw");
        expect(ShellContainerName).toBe("babylon-shell");
    });

    it("renders vertically split top and bottom panes with bottom height custom property", () => {
        const shellService = MakeShellServiceDefinition({ toolbarMode: "compact" }).factory();
        shellService.addSidePane({
            key: "Properties",
            title: "Properties",
            icon: () => null,
            content: () => null,
            horizontalLocation: "right",
            verticalLocation: "top",
        });
        shellService.addSidePane({
            key: "Statistics",
            title: "Statistics",
            icon: () => null,
            content: () => null,
            horizontalLocation: "right",
            verticalLocation: "bottom",
        });

        const markup = renderToStaticMarkup(createElement(SettingsStoreContext.Provider, { value: new TestSettingsStore() }, createElement(shellService.rootComponent)));

        expect(markup).toContain("--shell-bottom-pane-height:clamp(");
        expect(markup).toContain("fui-Divider");
        expect(markup).toContain('aria-label="Resize side pane height"');
        expect(markup).toContain('tabindex="0"');
        expect(markup).toContain('aria-hidden="true"');
        expect(markup).toContain('aria-label="Right side pane options"');
    });
});
