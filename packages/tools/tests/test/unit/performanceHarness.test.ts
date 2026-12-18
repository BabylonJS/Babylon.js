import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Browser, Page } from "@playwright/test";

const { registerTest } = vi.hoisted(() => ({
    registerTest: Object.assign(vi.fn(), { setTimeout: vi.fn() }),
}));

vi.mock("@playwright/test", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@playwright/test")>()),
    test: registerTest,
}));

vi.mock("@tools/test-tools", () => ({
    getGlobalConfig: () => ({ baseUrl: "http://candidate.test" }),
}));

vi.mock("fs", () => ({
    readFileSync: () =>
        JSON.stringify({
            environments: { latest: { baseUrl: "http://baseline.test" } },
            tests: [{ title: "Test scene", playgroundId: "test-scene" }],
        }),
}));

vi.mock("../playwright/visualizationPlaywright.utils", () => ({
    evaluateDisposeSceneForVisualization: vi.fn(),
    evaluateInitEngineForVisualization: vi.fn(),
    evaluatePrepareScene: vi.fn(),
}));

describe("Playwright performance harness", () => {
    let harness: typeof import("../playwright/performance.test");

    beforeEach(() => {
        vi.resetModules();
        registerTest.mockClear();
        vi.spyOn(console, "log").mockImplementation(() => {});
        for (const name of [
            "DEBUG",
            "TIMEOUT",
            "TEST_FILENAME",
            "LOG_TO_CONSOLE",
            "CONFIG_PATH",
            "EXCLUDE_REGEX_ARRAY",
            "PERFORMANCE_ENVIRONMENTS",
            "ACCEPTED_THRESHOLD",
            "FRAMES_TO_RENDER",
            "NUMBER_OF_PASSES",
            "CDN_VERSION",
            "CDN_VERSION_B",
        ]) {
            vi.stubEnv(name, undefined);
        }
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    // Supply deterministic render timings while exercising the real sampling loop
    // and the actual registered test callback, including Playwright's assertion.
    function createPage(times: number[]) {
        const remaining = [...times];
        return {
            goto: vi.fn(),
            waitForSelector: vi.fn(),
            waitForFunction: vi.fn(),
            setDefaultTimeout: vi.fn(),
            setViewportSize: vi.fn(),
            on: vi.fn(),
            off: vi.fn(),
            close: vi.fn(),
            evaluate: vi.fn(async (callback: unknown) => {
                if (callback === harness.evaluateRenderScene) {
                    if (!remaining.length) {
                        throw new Error("No render timing left");
                    }
                    return remaining.shift();
                }
                return undefined;
            }),
        };
    }

    it.each([
        { times: [8, 9, 10, 11, 100], mean: 10 },
        { times: [1020, 980, 1000, 990, 1010], mean: 1000 },
        { times: [0.9, 1, 1.1, 1.2, 10, 11], mean: 3.325 },
        { times: [100, 100, 100, 100, 100], mean: 100 },
    ])("trims the numeric extremes from $times", async ({ times, mean }) => {
        harness = await import("../playwright/performance.test");
        const page = createPage(times);
        const result = await harness.checkPerformanceOfScene(page as unknown as Page, "http://candidate.test", times.length);
        expect(result).toBeCloseTo(mean);
        expect(page.evaluate.mock.calls.filter(([callback]) => callback === harness.evaluateRenderScene)).toHaveLength(times.length);
    });

    it("keeps the minimum of five passes", async () => {
        harness = await import("../playwright/performance.test");
        const page = createPage([8, 9, 10, 11, 100]);
        await expect(harness.checkPerformanceOfScene(page as unknown as Page, "http://candidate.test", 2)).resolves.toBe(10);
        expect(page.evaluate.mock.calls.filter(([callback]) => callback === harness.evaluateRenderScene)).toHaveLength(5);
    });

    async function prepareScenario(candidate: number, threshold: string | undefined) {
        vi.stubEnv("ACCEPTED_THRESHOLD", threshold);
        harness = await import("../playwright/performance.test");
        expect(registerTest).toHaveBeenCalledTimes(1);
        const candidatePage = createPage(Array(6).fill(candidate));
        const baselinePage = createPage(Array(6).fill(100));
        const browser = {
            newPage: vi.fn().mockResolvedValueOnce(candidatePage).mockResolvedValueOnce(baselinePage),
        };
        const runScenario = registerTest.mock.calls[0][1] as (args: { browser: Browser }) => Promise<void>;
        return { run: () => runScenario({ browser: browser as unknown as Browser }), candidatePage, baselinePage };
    }

    it.each([
        { candidate: 80, threshold: undefined },
        { candidate: 100, threshold: undefined },
        { candidate: 104, threshold: undefined },
        { candidate: 105, threshold: undefined },
        { candidate: 120, threshold: "0.25" },
        { candidate: 100, threshold: "0" },
    ])("accepts candidate $candidate ms against baseline 100 ms with threshold $threshold", async ({ candidate, threshold }) => {
        const { run, candidatePage, baselinePage } = await prepareScenario(candidate, threshold);
        await expect(run()).resolves.toBeUndefined();
        expect(candidatePage.goto).toHaveBeenCalledWith("http://candidate.test/empty.html", { timeout: 0 });
        expect(baselinePage.goto).toHaveBeenCalledWith("http://baseline.test/empty.html", { timeout: 0 });
        expect(candidatePage.close).toHaveBeenCalledOnce();
        expect(baselinePage.close).toHaveBeenCalledOnce();
    });

    it.each([
        { candidate: 105.1, threshold: undefined },
        { candidate: 120, threshold: undefined },
        { candidate: 1000, threshold: undefined },
        { candidate: 130, threshold: "0.25" },
        { candidate: 101, threshold: "0" },
    ])("rejects candidate $candidate ms against baseline 100 ms with threshold $threshold", async ({ candidate, threshold }) => {
        const { run } = await prepareScenario(candidate, threshold);
        await expect(run()).rejects.toThrow("toBeLessThanOrEqual");
    });
});
