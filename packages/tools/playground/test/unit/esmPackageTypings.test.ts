import { preProcessFile } from "typescript";
import { expect, test, vi } from "vitest";

import { type IResolutionSnapshot } from "../../src/next/contracts/document";
import { EsmPackageTypings } from "../../src/next/editor/esmPackageTypings";

const Cdn = "https://esm.sh/";
const Package = "@example/pkg";
const Base = `${Cdn}${Package}@1.0.0`;
const Pin = { specifier: Package, version: "1.0.0" };
const ReadReferencesAsync = async (source: string) => preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName);

test("selects only canonical immutable bare package pins", () => {
    const resolution: IResolutionSnapshot = {
        policyVersion: 3,
        dependencies: {
            [`${Package}/feature`]: { specifier: `${Package}/feature`, version: "1.0.0", url: `${Base}/feature`, immutable: true },
            override: { specifier: "override", version: "1.0.0", url: "https://example.com/override.js", immutable: true },
            [Package]: { specifier: Package, version: "1.0.0", url: Base, immutable: true },
            mutable: { specifier: "mutable", version: "1.0.0", url: `${Cdn}mutable@1.0.0`, immutable: false },
            "https://example.com/script.js": { specifier: "https://example.com/script.js", url: "https://example.com/script.js", immutable: false },
        },
    };
    expect(EsmPackageTypings.Select(resolution)).toEqual([Pin, { specifier: `${Package}/feature`, version: "1.0.0" }]);
});

test("shares metadata, declaration graphs, and missing typings for each exact package version", async () => {
    const index = 'export type { Options } from "./opts.js"; export { make } from "./feature.d.ts";';
    const feature = 'import type { Options } from "./opts.js"; export declare function make(options: Options): void;';
    const options = 'import type { make } from "./feature.d.ts"; export interface Options { handler: typeof make; }';
    const responses = new Map([
        [`${Base}/package.json`, () => Response.json({ types: "./index.d.ts", exports: { "./feature": { import: { types: "./feature.d.ts" } } } })],
        [`${Base}/index.d.ts`, () => new Response(index)],
        [`${Base}/feature.d.ts`, () => new Response(feature)],
        [`${Base}/opts.d.ts`, () => new Response(options)],
        [`${Cdn}${Package}@2.0.0/package.json`, () => Response.json({ typings: "v2.d.mts" })],
        [`${Cdn}${Package}@2.0.0/v2.d.mts`, () => new Response("export declare const v2: true;")],
        [`${Cdn}untyped@1.0.0/package.json`, () => Response.json({ main: "./index.js" })],
        [`${Cdn}escape@1.0.0/package.json`, () => Response.json({ exports: { types: `${Base}/index.d.ts` } })],
    ]);
    const fetchMock = vi.fn(async (url: URL) => responses.get(url.href)?.() ?? new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
        const typings = new EsmPackageTypings();
        const pins = [
            { specifier: Package, version: "1.0.0" },
            { specifier: `${Package}/feature`, version: "1.0.0" },
            { specifier: "untyped", version: "1.0.0" },
            { specifier: "escape", version: "1.0.0" },
        ];
        const { signal } = new AbortController();
        const [first, second] = await Promise.all([typings.loadAsync(pins, ReadReferencesAsync, signal), typings.loadAsync(pins, ReadReferencesAsync, signal)]);
        const root = `file:///playground-next/packages/${Package}@1.0.0/`;
        expect(first).toEqual(second);
        expect(first.paths).toEqual({ [Package]: [`${root}index.d.ts`], [`${Package}/feature`]: [`${root}feature.d.ts`] });
        expect(first.libraries.map(({ content }) => content)).toEqual(expect.arrayContaining([index, feature, options, 'declare module "untyped";\ndeclare module "escape";']));
        expect(await typings.loadAsync([{ specifier: Package, version: "2.0.0" }], ReadReferencesAsync, signal)).toMatchObject({
            libraries: [{ content: "export declare const v2: true;" }],
        });
        expect(fetchMock.mock.calls.map(([url]) => url.href).sort()).toEqual([...responses.keys()].sort());
    } finally {
        vi.unstubAllGlobals();
    }
});

test("bounds graph concurrency and starts each timeout only when its fetch starts", async () => {
    const release = Promise.withResolvers<void>();
    let active = 0;
    let peak = 0;
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn(async (url: URL) => {
        switch (url.href) {
            case `${Base}/package.json`:
                return Response.json({ types: "./index.d.ts" });
            case `${Base}/index.d.ts`:
                return new Response(Array.from({ length: 10 }, (_, index) => `export * from "./${index}.d.ts";`).join("\n"));
            default:
                peak = Math.max(peak, ++active);
                await release.promise;
                active--;
                return new Response("export {};");
        }
    });
    vi.stubGlobal("fetch", fetchMock);
    const loading = new EsmPackageTypings().loadAsync([Pin], ReadReferencesAsync, new AbortController().signal);
    try {
        await vi.waitFor(() => expect(active).toBe(4));
        expect(fetchMock).toHaveBeenCalledTimes(6);
        expect(timeout).toHaveBeenCalledTimes(6);
        release.resolve();
        expect(await loading).toMatchObject({ libraries: expect.arrayContaining([expect.objectContaining({ uri: expect.stringMatching(/\/9\.d\.ts$/) })]), retry: false });
        expect(peak).toBe(4);
        expect(fetchMock).toHaveBeenCalledTimes(12);
    } finally {
        release.resolve();
        await loading;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

test.each(["file", "fan-out", "byte"])("exceeding the %s budget leaves the whole package untyped", async (budget) => {
    const fetchMock = vi.fn(async (url: URL) => {
        switch (url.href) {
            case `${Base}/package.json`:
                return Response.json({ types: "./index.d.ts", exports: { "./side": { types: "./side.d.ts" } } });
            case `${Base}/index.d.ts`: {
                const count = budget === "fan-out" ? 128 : budget === "file" ? 70 : 2;
                const extension = budget === "file" ? "" : ".d.ts";
                return new Response(Array.from({ length: count }, (_, index) => `export * from "./${index}${extension}";`).join("\n"));
            }
            case `${Base}/side.d.ts`:
                return new Response("export {};");
            default:
                if (budget === "file") {
                    return url.pathname.endsWith("/index.d.ts") ? new Response("export {};") : new Response(null, { status: 404 });
                }
                return new Response(`/*${"\u00e9".repeat(600_000)}*/`);
        }
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
        const result = await new EsmPackageTypings().loadAsync([Pin, { ...Pin, specifier: `${Package}/side` }], ReadReferencesAsync, new AbortController().signal);
        expect(result).toMatchObject({
            paths: {},
            libraries: [{ content: `declare module "${Package}";\ndeclare module "${Package}/side";` }],
            retry: false,
        });
        expect(Object.keys(result.paths)).toHaveLength(0);
        expect(fetchMock).toHaveBeenCalledTimes(budget === "file" ? 128 : budget === "fan-out" ? 3 : 5);
    } finally {
        vi.unstubAllGlobals();
    }
});

test("retries metadata, network, and timeout failures without refetching successes or definitive 404s", async () => {
    const missing = `${Cdn}missing@1.0.0/package.json`;
    const requests: string[] = [];
    let phase = 0;
    const fetchMock = vi.fn(async (url: URL) => {
        requests.push(url.href);
        switch (url.href) {
            case missing:
                return new Response(null, { status: 404 });
            case `${Base}/package.json`:
                return phase === 0 ? new Response(null, { status: 503 }) : Response.json({ types: "./index.d.ts" });
            case `${Base}/index.d.ts`:
                return new Response('export * from "./leaf.d.ts";');
            default:
                if (phase === 1) {
                    throw new TypeError("Network error");
                }
                if (phase === 2) {
                    throw new DOMException("Fetch deadline exceeded", "TimeoutError");
                }
                return new Response("export declare const ready: true;");
        }
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
        const loader = new EsmPackageTypings();
        const loadAsync = () => loader.loadAsync([Pin, { specifier: "missing", version: "1.0.0" }], ReadReferencesAsync, new AbortController().signal);
        for (phase = 0; phase <= 2; phase++) {
            const result = await loadAsync();
            expect(result.retry).toBe(true);
            expect(result.libraries).toEqual([expect.objectContaining({ content: `declare module "${Package}";\ndeclare module "missing";` })]);
        }
        const result = await loadAsync();
        expect(result.retry).toBe(false);
        expect(result.paths[Package]).toEqual([expect.stringMatching(/\/index\.d\.ts$/)]);
        expect(requests.filter((request) => request === missing)).toHaveLength(1);
        expect(requests.filter((request) => request === `${Base}/package.json`)).toHaveLength(2);
        expect(requests.filter((request) => request === `${Base}/index.d.ts`)).toHaveLength(1);
        expect(requests.filter((request) => request === `${Base}/leaf.d.ts`)).toHaveLength(3);
    } finally {
        vi.unstubAllGlobals();
    }
});

test("probes declaration siblings for nanoid/non-secure and JS, MJS, and CJS root or subpath exports", async () => {
    const nanoid = `${Cdn}nanoid@5.1.5`;
    const responses = new Map([
        [
            `${nanoid}/package.json`,
            () =>
                Response.json({
                    types: "./index.d.ts",
                    exports: { ".": { browser: "./index.browser.js", default: "./index.js" }, "./non-secure": "./non-secure/index.js" },
                }),
        ],
        [
            `${Base}/package.json`,
            () => Response.json({ exports: { ".": { browser: { import: "./root.mjs" }, default: "./unused.js" }, "./features/*": { default: "./out/*.cjs" } } }),
        ],
    ]);
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: URL) => responses.get(url.href)?.() ?? new Response("export declare const value: string;"))
    );
    try {
        const pins = [Pin, { ...Pin, specifier: `${Package}/features/other` }, { specifier: "nanoid/non-secure", version: "5.1.5" }];
        const result = await new EsmPackageTypings().loadAsync(pins, ReadReferencesAsync, new AbortController().signal);
        expect(result.paths).toEqual({
            [Package]: [expect.stringMatching(/\/root\.d\.mts$/)],
            [`${Package}/features/other`]: [expect.stringMatching(/\/out\/other\.d\.cts$/)],
            "nanoid/non-secure": [expect.stringMatching(/\/nanoid@5\.1\.5\/non-secure\/index\.d\.ts$/)],
        });
        expect(result.retry).toBe(false);
    } finally {
        vi.unstubAllGlobals();
    }
});

test("chooses the browser export's declarations without probing the inactive import branch", async () => {
    const fetchMock = vi.fn(async (url: URL) =>
        url.href === `${Base}/package.json`
            ? Response.json({ exports: { ".": { browser: "./b.js", import: { types: "./i.d.ts", default: "./i.js" } } } })
            : new Response(url.href === `${Base}/b.d.ts` ? "export declare const browser: true;" : "export declare const other: true;")
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
        const result = await new EsmPackageTypings().loadAsync([Pin], ReadReferencesAsync, new AbortController().signal);
        expect(result.paths[Package]).toEqual([expect.stringMatching(/\/b\.d\.ts$/)]);
        expect(result.libraries).toEqual([expect.objectContaining({ content: "export declare const browser: true;" })]);
        expect(fetchMock.mock.calls.map(([url]) => url.href).sort()).toEqual([`${Base}/package.json`, `${Base}/b.d.ts`].sort());
    } finally {
        vi.unstubAllGlobals();
    }
});

test("keeps a types-only browser branch when the runtime falls through to import", async () => {
    const fetchMock = vi.fn(async (url: URL) =>
        url.href === `${Base}/package.json`
            ? Response.json({ exports: { ".": { browser: { types: "./b.d.ts" }, import: { types: "./i.d.ts", default: "./i.js" } } } })
            : new Response("export declare const browser: true;")
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
        const result = await new EsmPackageTypings().loadAsync([Pin], ReadReferencesAsync, new AbortController().signal);
        expect(result.paths[Package]).toEqual([expect.stringMatching(/\/b\.d\.ts$/)]);
        expect(fetchMock.mock.calls.map(([url]) => url.href).sort()).toEqual([`${Base}/package.json`, `${Base}/b.d.ts`].sort());
    } finally {
        vi.unstubAllGlobals();
    }
});

test.each(["leaf.d.ts", "data.json"])("does not install a partial barrel when %s cannot be loaded", async (leaf) => {
    const responses = new Map([
        [`${Base}/package.json`, () => Response.json({ types: "./index.d.ts" })],
        [`${Base}/index.d.ts`, () => new Response(`export * from "./${leaf}";`)],
    ]);
    const fetchMock = vi.fn(async (url: URL) => responses.get(url.href)?.() ?? new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
        const loader = new EsmPackageTypings();
        const loadAsync = () => loader.loadAsync([Pin], ReadReferencesAsync, new AbortController().signal);
        const first = await loadAsync();
        expect(first.paths).toEqual({});
        expect(first.libraries).toEqual([expect.objectContaining({ content: `declare module "${Package}";` })]);
        expect(first.retry).toBe(false);
        expect(await loadAsync()).toEqual(first);
        const expected = [...responses.keys(), ...(leaf.endsWith(".json") ? [] : [`${Base}/${leaf}`])];
        expect(fetchMock.mock.calls.map(([url]) => url.href).sort()).toEqual(expected.sort());
    } finally {
        vi.unstubAllGlobals();
    }
});

test("evicts least recently used versions while retaining recently reused versions", async () => {
    const fetchMock = vi.fn(async (url: URL) =>
        url.pathname.endsWith("/package.json") ? Response.json({ types: "./index.d.ts" }) : new Response("export declare const value: string;")
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
        const loader = new EsmPackageTypings();
        const { signal } = new AbortController();
        const loadAsync = (major: number) => loader.loadAsync([{ specifier: Package, version: `${major}.0.0` }], ReadReferencesAsync, signal);
        for (let major = 1; major <= 8; major++) {
            await loadAsync(major);
        }
        const first = await loadAsync(1);
        expect(fetchMock).toHaveBeenCalledTimes(16);
        await loadAsync(9);
        expect(await loadAsync(1)).toEqual(first);
        expect(fetchMock).toHaveBeenCalledTimes(18);
        await loadAsync(2);
        expect(fetchMock.mock.calls.slice(-2).map(([url]) => url.href)).toEqual([`${Cdn}${Package}@2.0.0/package.json`, `${Cdn}${Package}@2.0.0/index.d.ts`]);
        expect(fetchMock).toHaveBeenCalledTimes(20);
    } finally {
        vi.unstubAllGlobals();
    }
});
