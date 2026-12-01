import { expect, test } from "@playwright/test";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test("Playground resolver worker loads with the preview", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(nextUrl!, { waitUntil: "load" });

    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    await expect.poll(async () => page.evaluate(() => performance.getEntriesByType("resource").some((entry) => entry.name.includes("compiler.worker")))).toBe(true);
    const workerUrl = await page.evaluate(() => performance.getEntriesByType("resource").find((entry) => entry.name.includes("compiler.worker"))!.name);
    const compilation = await page.evaluate(async (url) => {
        const worker = new Worker(url, { type: "module" });
        try {
            type CompileResponse = { modules?: Record<string, string>; sourceMaps?: Record<string, string>; error?: { message: string; file: string } };
            const compileAsync = (files: Record<string, string>) =>
                new Promise<CompileResponse>((resolve) => {
                    worker.onmessage = (event) => resolve(event.data);
                    worker.postMessage({ id: 1, files });
                });
            return {
                esm: await compileAsync({ "index.ts": "const answer: number = 42; export { answer };", "globals.d.ts": "declare const version: string;" }),
                commonJs: await compileAsync({ "index.cjs": "module.exports = 42;" }),
                local: await compileAsync({
                    "index.ts": 'import "./helper.js"; export * from "./widgets"; export const load = () => import("./helper.js");',
                    "helper.ts": "export const answer = 42;",
                    "widgets/index.jsx": "export const widget = 42;",
                }),
            };
        } finally {
            worker.terminate();
        }
    }, workerUrl);

    expect(compilation.esm.error).toBeUndefined();
    expect(compilation.esm.modules?.["index.ts"]).toContain("const answer = 42");
    expect(compilation.esm.modules).not.toHaveProperty(["globals.d.ts"]);
    expect(compilation.esm.sourceMaps?.["index.ts"]).toContain('"version":3');
    expect(compilation.esm.sourceMaps).not.toHaveProperty(["globals.d.ts"]);
    expect(compilation.commonJs.error).toMatchObject({ file: "index.cjs", message: expect.stringContaining("CommonJS files are not supported") });
    expect(compilation.local.error).toBeUndefined();
    expect(compilation.local.modules?.["index.ts"]).toContain('import "./helper.ts"');
    expect(compilation.local.modules?.["index.ts"]).toContain('from "./widgets/index.jsx"');
    expect(compilation.local.modules?.["index.ts"]).toContain('import("./helper.ts")');
    expect(compilation.local.sourceMaps?.["index.ts"]).toContain("./helper.js");
    expect(errors).toEqual([]);
});
