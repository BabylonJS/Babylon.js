import { afterEach, describe, expect, it, vi } from "vitest";

import { MountEsmBundlesAsync } from "../fixtures/nextEsmBundles";

describe("next ESM bundle fixtures", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("uses the ESM package at the same deployed snapshot reference", async () => {
        vi.stubEnv("SNAPSHOT", "refs/pull/19326/merge");
        vi.stubEnv("PLAYGROUND_BASE_URL", "https://snapshots.example/PLAYGROUND/refs/pull/19326/merge/");
        const get = vi.fn().mockResolvedValue({ ok: () => true });
        const page = { request: { get } };

        await expect(MountEsmBundlesAsync(page as never, "https://playground.example/__esm/")).resolves.toBe("https://snapshots.example/esm/refs/pull/19326/merge/");
        expect(get).toHaveBeenCalledWith("https://snapshots.example/esm/refs/pull/19326/merge/manifest.json");
    });
});
