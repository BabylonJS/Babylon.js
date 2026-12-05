import { afterEach, describe, expect, it, vi } from "vitest";

import { IsLocalEsmBundleFile, MountEsmBundlesAsync } from "../fixtures/nextEsmBundles";

describe("next ESM bundle fixtures", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("uses the ESM package at the same deployed snapshot reference", async () => {
        vi.stubEnv("SNAPSHOT", "refs/pull/19326/merge");
        vi.stubEnv("PLAYGROUND_BASE_URL", "https://snapshots.example/PLAYGROUND/refs/pull/19326/merge/");
        const get = vi.fn().mockResolvedValue({ ok: () => true });
        const page = { request: { get } };

        await expect(MountEsmBundlesAsync(page as never, "https://playground.example/__esm/")).resolves.toBe("https://snapshots.example/refs/pull/19326/merge/esm/");
        expect(get).toHaveBeenCalledWith("https://snapshots.example/refs/pull/19326/merge/esm/manifest.json");
    });

    it("fails instead of skipping when a deployed graph is missing", async () => {
        vi.stubEnv("SNAPSHOT", "refs/pull/19326/merge");
        vi.stubEnv("PLAYGROUND_BASE_URL", "https://snapshots.example/PLAYGROUND/refs/pull/19326/merge/");
        const page = { request: { get: vi.fn().mockResolvedValue({ ok: () => false }) } };

        await expect(MountEsmBundlesAsync(page as never, "https://playground.example/__esm/")).rejects.toThrow("deployed ESM bundle graph is unavailable");
    });

    it("allows only manifest-listed flat local bundle files", () => {
        const files = new Set(["manifest.json", "babylon.esm.js"]);

        expect(IsLocalEsmBundleFile("babylon.esm.js", files)).toBe(true);
        expect(IsLocalEsmBundleFile("../package.json", files)).toBe(false);
        expect(IsLocalEsmBundleFile("nested/bundle.js", files)).toBe(false);
    });
});
