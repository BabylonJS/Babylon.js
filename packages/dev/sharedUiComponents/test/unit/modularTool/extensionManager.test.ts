/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it, vi } from "vitest";

import { ExtensionManager } from "../../../src/modularTool/extensibility/extensionManager";
import { type IExtensionFeed } from "../../../src/modularTool/extensibility/extensionFeed";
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

    it("rejects installation when available storage cannot persist metadata", async () => {
        const metadata = { name: "test-extension", description: "Test extension" };
        const feed: IExtensionFeed = {
            name: "test-feed",
            queryExtensionsAsync: async () => ({
                totalCount: 1,
                getExtensionMetadataAsync: async () => [metadata],
            }),
            getExtensionModuleAsync: async () => ({ default: {} }),
        };
        const manager = await ExtensionManager.CreateAsync("Test", new ServiceContainer("test"), [feed], vi.fn());
        const query = await manager.queryExtensionsAsync();
        const [extension] = await query.getExtensionsAsync(0, 1);
        vi.spyOn(localStorage, "setItem").mockImplementation(() => {
            throw new DOMException("Quota exceeded", "QuotaExceededError");
        });

        await expect(extension.installAsync()).rejects.toMatchObject({ name: "QuotaExceededError" });
        manager.dispose();
    });
});
