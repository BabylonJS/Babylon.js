import { afterEach, describe, expect, it, vi } from "vitest";
import { AdvancedDynamicTexture } from "../../src/2D/advancedDynamicTexture";

describe("AdvancedDynamicTexture dispose", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("unregisters clipboard events so copy/cut/paste are not blocked after dispose", () => {
        // The Node unit environment has no DOM EventTarget on globalThis,
        // so stub `self` with a real EventTarget the handlers can attach to.
        const target = new EventTarget();
        vi.stubGlobal("self", target);
        const adt = Object.create(AdvancedDynamicTexture.prototype) as AdvancedDynamicTexture;
        const internal = adt as any;
        internal._onClipboardCopy = vi.fn();
        internal._onClipboardCut = vi.fn();
        internal._onClipboardPaste = vi.fn();
        // dispose() bails out early without a scene, but the clipboard
        // handlers live on window and must still be removed.
        internal.getScene = () => null;

        adt.registerClipboardEvents();
        target.dispatchEvent(new Event("copy"));
        expect(internal._onClipboardCopy).toHaveBeenCalledTimes(1);

        adt.dispose();

        target.dispatchEvent(new Event("copy"));
        target.dispatchEvent(new Event("cut"));
        target.dispatchEvent(new Event("paste"));
        expect(internal._onClipboardCopy).toHaveBeenCalledTimes(1);
        expect(internal._onClipboardCut).not.toHaveBeenCalled();
        expect(internal._onClipboardPaste).not.toHaveBeenCalled();
    });

    it("does not throw on dispose when there is no DOM self", () => {
        // Hosts without a DOM (e.g. Node) have no `self`; dispose() must
        // not throw trying to unregister clipboard events there.
        vi.stubGlobal("self", undefined);
        const adt = Object.create(AdvancedDynamicTexture.prototype) as AdvancedDynamicTexture;
        const internal = adt as any;
        internal.getScene = () => null;

        expect(() => adt.dispose()).not.toThrow();
        expect(() => adt.unRegisterClipboardEvents()).not.toThrow();
    });
});
