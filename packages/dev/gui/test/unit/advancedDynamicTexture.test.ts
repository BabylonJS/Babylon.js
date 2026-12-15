import { afterEach, describe, expect, it, vi } from "vitest";
import { AdvancedDynamicTexture } from "../../src/2D/advancedDynamicTexture";

describe("AdvancedDynamicTexture dispose", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("unregisters clipboard events so copy/cut/paste are not blocked after dispose", () => {
        vi.stubGlobal("self", globalThis);
        const adt = Object.create(AdvancedDynamicTexture.prototype) as AdvancedDynamicTexture;
        const internal = adt as any;
        internal._onClipboardCopy = vi.fn();
        internal._onClipboardCut = vi.fn();
        internal._onClipboardPaste = vi.fn();
        // dispose() bails out early without a scene, but the clipboard
        // handlers live on window and must still be removed.
        internal.getScene = () => null;

        const removeSpy = vi.spyOn(globalThis, "removeEventListener");
        adt.registerClipboardEvents();
        adt.dispose();

        expect(removeSpy).toHaveBeenCalledWith("copy", internal._onClipboardCopy);
        expect(removeSpy).toHaveBeenCalledWith("cut", internal._onClipboardCut);
        expect(removeSpy).toHaveBeenCalledWith("paste", internal._onClipboardPaste);
    });
});
