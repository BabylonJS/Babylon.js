import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { vi } from "vitest";
import { NativePage } from "../playwright/nativePage";

describe("NativePage external transport", () => {
    let directory: string;
    let filename: string;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), "native-page-transport-"));
        filename = path.join(directory, "transport.cjs");
        fs.writeFileSync(
            filename,
            `
            const state = { requests: [], closed: 0, aborted: undefined, failNextRequest: undefined };
            module.exports = {
                state,
                createTransport: async (onConsole, signal) => {
                    state.signal = signal;
                    state.console = onConsole;
                    return {
                        request: async (method, fields, timeoutMs) => {
                            state.requests.push({ method, fields, timeoutMs });
                            if (state.failNextRequest) {
                                const message = state.failNextRequest;
                                state.failNextRequest = undefined;
                                throw new Error(message);
                            }
                            if (method === "SCREENSHOT") { return Buffer.from([137, 80, 78, 71]); }
                            return Buffer.from('{"value":42}');
                        },
                        abort: error => { state.aborted = error.message; },
                        close: async () => { state.closed++; }
                    };
                }
            };
        `
        );
        vi.stubEnv("BABYLON_NATIVE_TRANSPORT", filename);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        delete require.cache[filename];
        fs.rmSync(filename);
        fs.rmdirSync(directory);
    });

    function fixture(): {
        state: {
            requests: { method: string; fields: string[]; timeoutMs: number }[];
            closed: number;
            aborted?: string;
            failNextRequest?: string;
            signal: AbortSignal;
            console: (level: string, text: string) => void;
        };
    } {
        return require(filename);
    }

    it("uses the existing evaluation, viewport, screenshot and console APIs", async () => {
        const page = await NativePage.launch();
        expect(await page.evaluate(() => 42)).toBe(42);
        await page.setViewportSize({ width: 600, height: 400 });
        expect(await page.screenshot()).toEqual(Buffer.from([137, 80, 78, 71]));
        const listener = vi.fn();
        page.on("console", listener);
        fixture().state.console("error", "native error");
        expect(listener.mock.calls[0][0].text()).toBe("native error");
        const requests = fixture().state.requests;
        expect(requests.map((request) => request.method)).toEqual(["EVALUATE", "RESIZE", "SCREENSHOT"]);
        expect(Buffer.from(requests[0].fields[0], "base64").toString()).toContain("JSON.stringify({ value })");
        expect(requests[1].fields).toEqual(["600", "400"]);
        expect(fixture().state.signal).toBeInstanceOf(AbortSignal);
        await page.close();
    });

    it("passes command deadlines and closes exactly once after abort", async () => {
        const page = await NativePage.launch();
        page.setDefaultTimeout(123);
        await page.screenshot();
        expect(fixture().state.requests[0].timeoutMs).toBe(123);
        page.abort(new Error("failed scene"));
        await Promise.all([page.close(), page.close()]);
        expect(fixture().state.aborted).toBe("failed scene");
        expect(fixture().state.closed).toBe(1);
        await expect(page.evaluate("1")).rejects.toThrow("failed scene");
    });

    it("keeps the transport usable after a remote JavaScript error", async () => {
        const page = await NativePage.launch();
        fixture().state.failNextRequest = "scene failed";
        await expect(page.evaluate("bad()")).rejects.toThrow("scene failed");
        await expect(page.evaluate("1")).resolves.toBe(42);
        await page.close();
    });

    it("rejects invalid viewport and timeout values before sending commands", async () => {
        const page = await NativePage.launch();
        await expect(page.setViewportSize({ width: 0, height: 400 })).rejects.toThrow("Invalid native viewport");
        expect(() => page.setDefaultTimeout(-1)).toThrow("Invalid native page timeout");
        expect(fixture().state.requests).toEqual([]);
        await page.close();
    });

    it("rejects an invalid factory or startup deadline", async () => {
        fs.writeFileSync(filename, "module.exports = {};");
        await expect(NativePage.launch()).rejects.toThrow("must export createTransport");
        delete require.cache[filename];
        fs.writeFileSync(filename, "module.exports = {createTransport: async () => { throw new Error('must not launch'); }};");
        vi.stubEnv("BABYLON_NATIVE_STARTUP_TIMEOUT_MS", "-1");
        await expect(NativePage.launch()).rejects.toThrow("must be a positive integer");
    });

    it("requires an external transport instead of falling back to a local executable", async () => {
        vi.stubEnv("BABYLON_NATIVE_TRANSPORT", "");
        vi.stubEnv("BABYLON_NATIVE_PLAYGROUND", process.execPath);
        await expect(NativePage.launch()).rejects.toThrow("BABYLON_NATIVE_TRANSPORT must point to a module");
    });
});
