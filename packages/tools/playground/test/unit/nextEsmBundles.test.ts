import { readFile } from "node:fs/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { IsLocalEsmBundleFile, MountEsmBundlesAsync } from "../fixtures/nextEsmBundles";

vi.mock("node:fs/promises", async (importOriginal) => {
    const original = await importOriginal<typeof import("node:fs/promises")>();
    return { ...original, readFile: vi.fn(original.readFile) };
});

describe("next ESM bundle fixtures", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.mocked(readFile).mockReset();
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

    it("fails instead of skipping a malformed local manifest", async () => {
        vi.mocked(readFile).mockResolvedValue("{");
        const page = { request: { get: vi.fn() } };

        await expect(MountEsmBundlesAsync(page as never, "https://playground.example/__esm/")).rejects.toThrow(/Unable to parse .*manifest\.json/u);
    });

    it("surfaces unexpected local manifest read failures", async () => {
        vi.mocked(readFile).mockRejectedValue(Object.assign(new Error("permission denied"), { code: "EACCES" }));
        const page = { request: { get: vi.fn() } };

        await expect(MountEsmBundlesAsync(page as never, "https://playground.example/__esm/")).rejects.toThrow(/Unable to read .*manifest\.json/u);
    });

    it("skips local ESM browser tests when the optional manifest is absent", async () => {
        vi.mocked(readFile).mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" }));
        const page = { request: { get: vi.fn() } };

        await expect(MountEsmBundlesAsync(page as never, "https://playground.example/__esm/")).resolves.toBeUndefined();
    });
});
