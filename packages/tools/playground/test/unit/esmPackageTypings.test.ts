import { preProcessFile } from "typescript";
import { expect, test, vi } from "vitest";

import { type IResolutionSnapshot } from "../../src/next/contracts/document";
import { EsmPackageTypings } from "../../src/next/editor/esmPackageTypings";

const Cdn = "https://esm.sh/";
const Package = "@example/pkg";
const Base = `${Cdn}${Package}@1.0.0`;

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
    expect(EsmPackageTypings.Select(resolution)).toEqual([
        { specifier: Package, version: "1.0.0" },
        { specifier: `${Package}/feature`, version: "1.0.0" },
    ]);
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
        const readReferencesAsync = async (source: string) => preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName);
        const [first, second] = await Promise.all([typings.loadAsync(pins, readReferencesAsync), typings.loadAsync(pins, readReferencesAsync)]);
        const root = `file:///playground-next/packages/${Package}@1.0.0/`;
        expect(first).toEqual(second);
        expect(first.paths).toEqual({ [Package]: [`${root}index.d.ts`], [`${Package}/feature`]: [`${root}feature.d.ts`] });
        expect(first.libraries.map(({ content }) => content)).toEqual(expect.arrayContaining([index, feature, options, 'declare module "untyped";\ndeclare module "escape";']));
        expect(await typings.loadAsync([{ specifier: Package, version: "2.0.0" }], readReferencesAsync)).toMatchObject({
            libraries: [{ content: "export declare const v2: true;" }],
        });
        expect(fetchMock.mock.calls.map(([url]) => url.href).sort()).toEqual([...responses.keys()].sort());
    } finally {
        vi.unstubAllGlobals();
    }
});
