/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from "vitest";

import { ExtensionManager } from "../../../src/modularTool/extensibility/extensionManager";
import { ServiceContainer } from "../../../src/modularTool/modularity/serviceContainer";

describe("ExtensionManager storage", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.clear();
    });

    it("rehydrates from localStorage when storage is available", async () => {
        const getItem = vi.spyOn(localStorage, "getItem");

        const manager = await ExtensionManager.CreateAsync("Test", new ServiceContainer("test"), [], vi.fn());

        expect(getItem).toHaveBeenCalledWith("Babylon/Test/Extensions/InstalledExtensions");
        manager.dispose();
    });

    it("creates without persisted extensions when localStorage is unavailable", async () => {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
        Object.defineProperty(globalThis, "localStorage", {
            configurable: true,
            get: () => {
                throw new DOMException("Access denied", "SecurityError");
            },
        });

        try {
            const manager = await ExtensionManager.CreateAsync("Test", new ServiceContainer("test"), [], vi.fn());
            await expect(manager.queryExtensionsAsync("", [], true)).resolves.toMatchObject({ totalCount: 0 });
            manager.dispose();
        } finally {
            if (descriptor) {
                Object.defineProperty(globalThis, "localStorage", descriptor);
            }
        }
    });
});
