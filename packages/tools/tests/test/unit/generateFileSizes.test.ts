import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const https = require("node:https") as typeof import("node:https");
const { compareFileSizesAsync, getMasterBaselineUrl } = require("../../scripts/generateFileSizes.js") as {
    compareFileSizesAsync: (
        sizes: Record<string, { main: number; async: number }>,
        env: Record<string, string>,
        log: (message: string) => void,
        timeoutMs?: number
    ) => Promise<boolean>;
    getMasterBaselineUrl: (env: Record<string, string>) => string;
};

const releaseUrl = "https://cdn.babylonjs.com/fileSizes.json";
const prEnv = { BUILD_REASON: "PullRequest", SNAPSHOT_CDN_URL: "https://snapshots.example.net" };
const masterUrl = getMasterBaselineUrl(prEnv);

type MockResponse = { body: unknown } | "stall";

function mockHttps(responses: Record<string, MockResponse>) {
    return vi.spyOn(https, "get").mockImplementation(((url: string, callback: (response: EventEmitter) => void) => {
        const request = new EventEmitter() as EventEmitter & { setTimeout: (ms: number, onTimeout: () => void) => void; destroy: () => void };
        request.destroy = vi.fn();
        const response = responses[url];
        request.setTimeout = (_ms, onTimeout) => {
            if (response === "stall") {
                setImmediate(onTimeout);
            }
        };
        if (response !== "stall") {
            setImmediate(() => {
                const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {}, resume: vi.fn(), setEncoding: vi.fn() });
                callback(res);
                res.emit("data", JSON.stringify(response.body));
                res.emit("end");
            });
        }
        return request;
    }) as unknown as typeof https.get);
}

function thinEngineSizes(main: number) {
    return { thinEngineOnly: { main, async: -1 } };
}

async function runAsync(currentSize: number, responses: Record<string, MockResponse>, env: Record<string, string> = prEnv) {
    mockHttps(responses);
    const messages: string[] = [];
    const passed = await compareFileSizesAsync(thinEngineSizes(currentSize), env, (message) => messages.push(message));
    return { passed, messages };
}

describe("generateFileSizes growth caps", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const release = { body: { thinEngineOnly: { main: 160000, async: -1 } } };

    it("measures the cap against master rather than the release", async () => {
        const master = { body: { thinEngineOnly: { main: 162000, async: -1 } } };
        expect((await runAsync(163000, { [releaseUrl]: release, [masterUrl]: master })).passed).toBe(true);

        const { passed, messages } = await runAsync(164500, { [releaseUrl]: release, [masterUrl]: master });
        expect(passed).toBe(false);
        expect(messages).toContain(
            "##[error] File size for thinEngineOnly has increased from 162000 (master) to 164500 - grew 2500 bytes, more than the 2000 byte cap for this case"
        );
    });

    it("falls back to the release when the master entry is malformed", async () => {
        const { passed, messages } = await runAsync(163000, { [releaseUrl]: release, [masterUrl]: { body: { thinEngineOnly: {} } } });
        expect(passed).toBe(false);
        expect(messages.some((message) => message.includes("no valid size for thinEngineOnly"))).toBe(true);
        expect(messages.some((message) => message.includes("from 160000 (release)"))).toBe(true);
    });

    it("falls back to the release when the master request stalls", async () => {
        const { passed, messages } = await runAsync(163000, { [releaseUrl]: release, [masterUrl]: "stall" });
        expect(passed).toBe(false);
        expect(messages.some((message) => message.includes("timed out"))).toBe(true);
    });

    it("checks the cap when the release report lacks the case", async () => {
        const master = { body: { thinEngineOnly: { main: 162000, async: -1 } } };
        const { passed } = await runAsync(164500, { [releaseUrl]: { body: {} }, [masterUrl]: master });
        expect(passed).toBe(false);
    });

    it("skips the cap and the master request outside pull request builds", async () => {
        const getSpy = mockHttps({ [releaseUrl]: release });
        const messages: string[] = [];
        const passed = await compareFileSizesAsync(thinEngineSizes(163000), { BUILD_REASON: "BatchedCI" }, (message) => messages.push(message));
        expect(passed).toBe(true);
        expect(getSpy).toHaveBeenCalledTimes(1);
        expect(getSpy.mock.calls[0][0]).toBe(releaseUrl);
    });
});
