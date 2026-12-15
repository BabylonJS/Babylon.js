import { execFile, execFileSync, type ExecFileOptions } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, type TestContext } from "vitest";

const execFileAsync = promisify(execFile);

describe("production build helpers", () => {
    // Every test works in a directory of its own, so that the Nx tests, which mostly wait for Nx processes, run concurrently.
    const useDirectory = ({ onTestFinished }: TestContext) => {
        const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "babylon-production-build-")));
        // A test that times out stops the processes it started, and waits for them to exit before its directory is removed
        const controller = new AbortController();
        const exits: Promise<unknown>[] = [];
        const execAsync = async (file: string, args: string[], options: ExecFileOptions) => {
            const execution = execFileAsync(file, args, { ...options, signal: controller.signal });
            exits.push(new Promise((resolve) => execution.child.once("close", resolve)));
            return await execution;
        };
        onTestFinished(async () => {
            controller.abort();
            await Promise.all(exits);
            rmSync(directory, { recursive: true, force: true });
        });
        const write = (file: string, content: string) => {
            const fullPath = join(directory, file);
            mkdirSync(resolve(fullPath, ".."), { recursive: true });
            writeFileSync(fullPath, content);
        };
        return { directory, write, execAsync };
    };

    it("shares TypeScript emit across entries and preserves const enums, decorators, and source maps", { timeout: 30_000 }, (context) => {
        const { directory, write } = useDirectory(context);
        write(
            "tsconfig.json",
            JSON.stringify({
                compilerOptions: {
                    target: "ES2015",
                    module: "ESNext",
                    moduleResolution: "bundler",
                    skipLibCheck: true,
                    useDefineForClassFields: false,
                    types: [],
                    paths: { tslib: [resolve("node_modules/tslib/tslib.d.ts")] },
                },
                include: ["*.ts"],
            })
        );
        write("values.ts", "export const enum Values { answer = 42 }\n");
        write(
            "first.ts",
            [
                'import { Values } from "./values";',
                "function identity<T extends Function>(value: T) { return value; }",
                "@identity export class Example { value = Values.answer; }",
            ].join("\n")
        );
        write("second.ts", 'import { Values } from "./values"; export const answer = Values.answer;');
        const helper = pathToFileURL(resolve("packages/public/rollupTypeScript.mjs")).href;
        const rollup = pathToFileURL(resolve("node_modules/rollup/dist/es/rollup.js")).href;
        const typescriptPlugin = pathToFileURL(resolve("node_modules/@rollup/plugin-typescript/dist/es/index.js")).href;
        const script = `
            import { createTypeScriptEmitPlugins } from ${JSON.stringify(helper)};
            import { rollup } from ${JSON.stringify(rollup)};
            import typescript from ${JSON.stringify(typescriptPlugin)};
            async function bundle(plugin) {
                const result = await rollup({ input: "./first.ts", external: ["tslib"], plugins: [plugin] });
                try {
                    return (await result.generate({ format: "cjs", sourcemap: true })).output[0].code;
                } finally {
                    await result.close();
                }
            }
            const original = await bundle(typescript({
                tsconfig: "tsconfig.json", outDir: undefined, declaration: false,
                declarationMap: false, sourceMap: true, inlineSources: true
            }));
            const shared = await bundle(createTypeScriptEmitPlugins("tsconfig.json")());
            const plugins = createTypeScriptEmitPlugins("tsconfig.json");
            const context = { error(message) { throw new Error(message); } };
            const first = plugins();
            first.buildStart.call(context);
            const a = first.load(${JSON.stringify(join(directory, "first.ts"))});
            // A second entry must reuse the first emit, not read the edited source.
            const fs = await import('node:fs');
            fs.writeFileSync("values.ts", "export const enum Values { answer = 99 }");
            const second = plugins();
            second.buildStart.call(context);
            const b = second.load(${JSON.stringify(join(directory, "second.ts"))});
            second.watchChange();
            second.buildStart.call(context);
            const changed = second.load(${JSON.stringify(join(directory, "second.ts"))});
            console.log(JSON.stringify({ a, b, changed, equivalent: original === shared, missing: second.load("missing.ts") }));
        `;
        const output = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: directory, encoding: "utf8" }));
        expect(output.a.code).toContain("__esDecorate");
        expect(output.a.code).toContain("42");
        expect(output.a.code).not.toContain('from "./values"');
        expect(output.b.code).toContain("42");
        expect(output.b.code).not.toContain("99");
        expect(output.changed.code).toContain("99");
        expect(output.equivalent).toBe(true);
        expect(output.a.map.sources).toEqual([join(directory, "first.ts")]);
        expect(output.a.map.sourcesContent[0]).toContain("@identity");
        expect(output.missing).toBeNull();
    });

    it("fails explicitly for invalid TypeScript instead of caching an incomplete emit", { timeout: 30_000 }, (context) => {
        const { directory, write } = useDirectory(context);
        write("tsconfig.json", JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ["*.ts"] }));
        write("bad.ts", "export const value: number = 'wrong';");
        const helper = pathToFileURL(resolve("packages/public/rollupTypeScript.mjs")).href;
        const script = `
            import { createTypeScriptEmitPlugins } from ${JSON.stringify(helper)};
            createTypeScriptEmitPlugins("tsconfig.json")().buildStart.call({ error(message) { throw new Error(message); } });
        `;
        expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: directory, stdio: "pipe" })).toThrow(/TS2322/);
    });

    it("recreates complete UMD documentation deterministically from restored package declarations", (context) => {
        const { directory, write } = useDirectory(context);
        write("packages/public/glTF2Interface/babylon.glTF2Interface.d.ts", "gltf");
        for (const [name, initialize] of [
            ["babylonjs-gui", false],
            ["babylonjs", true],
        ] as const) {
            write(
                `packages/public/umd/${name}/config.json`,
                JSON.stringify({
                    filename: `${name}.module.d.ts`,
                    outputDirectory: ".",
                    addToDocumentation: true,
                    initDocumentation: initialize,
                })
            );
            write(`packages/public/umd/${name}/${name}.d.ts`, name);
        }
        const helper = pathToFileURL(resolve("scripts/generateUMDDocumentation.mjs")).href;
        const script = `
            import { generateUMDDocumentation } from ${JSON.stringify(helper)};
            generateUMDDocumentation(${JSON.stringify(directory)});
        `;
        execFileSync(process.execPath, ["--input-type=module", "-e", script]);
        const file = join(directory, ".snapshot/documentation.d.ts");
        expect(readFileSync(file, "utf8")).toBe("gltf\nbabylonjs\nbabylonjs-gui");
        writeFileSync(file, "stale documentation");
        execFileSync(process.execPath, ["--input-type=module", "-e", script]);
        expect(readFileSync(file, "utf8")).toBe("gltf\nbabylonjs\nbabylonjs-gui");
        rmSync(join(directory, "packages/public/umd/babylonjs-gui/babylonjs-gui.d.ts"));
        expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", script], { stdio: "pipe" })).toThrow();
        expect(readFileSync(file, "utf8")).toBe("gltf\nbabylonjs\nbabylonjs-gui");
    });

    it.concurrent("builds MCP packaging prerequisites once when an editor shares their outputs", { timeout: 60_000 }, async (context) => {
        const { directory, write, execAsync } = useDirectory(context);
        write("nx.json", readFileSync(resolve("nx.json"), "utf8"));
        write("scripts/nxCleanCache.mjs", readFileSync(resolve("scripts/nxCleanCache.mjs"), "utf8"));
        const nxPackage = JSON.parse(readFileSync(resolve("node_modules/nx/package.json"), "utf8"));
        write("package.json", JSON.stringify({ private: true, workspaces: ["packages/tools/*", "packages/public/@babylonjs/*"], devDependencies: { nx: nxPackage.version } }));
        write(".gitignore", ".nx\nnode_modules\n.counts\n**/dist\n");
        const projectRoot = "packages/public/@babylonjs/mcp-servers";
        const manifest = JSON.parse(readFileSync(resolve(projectRoot, "package.json"), "utf8"));
        manifest.scripts.clean = "node clean.cjs";
        manifest.scripts["copy:servers"] = "node copy.cjs";
        write(`${projectRoot}/package.json`, JSON.stringify(manifest));
        write(`${projectRoot}/clean.cjs`, 'require("node:fs").rmSync("dist", { recursive: true, force: true });');
        const tools = [
            "mcp-server-core",
            "snippetLoader",
            "ngeMcpCommon",
            ...["flow-graph", "gui", "nge", "nme", "npe", "nrge", "smart-filters"].map((name) => `${name}-mcp-server`),
        ];
        for (const tool of tools) {
            const toolRoot = `packages/tools/${tool}`;
            const toolManifest = JSON.parse(readFileSync(resolve(toolRoot, "package.json"), "utf8"));
            const dependencies = Object.fromEntries(
                Object.entries({ ...toolManifest.dependencies, ...toolManifest.devDependencies }).filter(([name]) => name.startsWith("@tools/"))
            );
            write(`${toolRoot}/package.json`, JSON.stringify({ name: toolManifest.name, version: "1.0.0", scripts: { build: "node build.cjs" }, dependencies }));
            write(
                `${toolRoot}/build.cjs`,
                `
                    const fs = require("node:fs");
                    fs.mkdirSync("dist", { recursive: true });
                    fs.writeFileSync("dist/index.js", "built");
                    const counter = ${JSON.stringify(join(directory, ".counts", tool))};
                    fs.mkdirSync(require("node:path").dirname(counter), { recursive: true });
                    fs.writeFileSync(counter, String(fs.existsSync(counter) ? Number(fs.readFileSync(counter)) + 1 : 1));
                `
            );
        }
        write(
            `${projectRoot}/copy.cjs`,
            `
                const fs = require("node:fs");
                for (const tool of ${JSON.stringify(tools.filter((tool) => tool.endsWith("-mcp-server")))}) {
                    if (fs.readFileSync("../../../tools/" + tool + "/dist/index.js", "utf8") !== "built") throw new Error(tool);
                }
                fs.mkdirSync("dist", { recursive: true });
                fs.writeFileSync("dist/packaged", "ready");
            `
        );
        write("packages/tools/editor/package.json", JSON.stringify({ name: "editor", scripts: { build: "node build.cjs" }, dependencies: { "@tools/mcp-server-core": "1.0.0" } }));
        write("packages/tools/editor/build.cjs", 'require("node:fs").readFileSync("../mcp-server-core/dist/index.js");');
        symlinkSync(resolve("node_modules"), join(directory, "node_modules"), process.platform === "win32" ? "junction" : "dir");
        await execAsync(
            process.execPath,
            [resolve("node_modules/nx", nxPackage.bin.nx), "run-many", "--target=build", "--projects=@babylonjs/mcp-servers,editor", "--parallel=2"],
            {
                cwd: directory,
                encoding: "utf8",
                env: { ...process.env, NX_DAEMON: "false", NX_TUI: "false", NX_ISOLATE_PLUGINS: "false" },
            }
        );
        for (const tool of tools) {
            expect(readFileSync(join(directory, ".counts", tool), "utf8"), tool).toBe("1");
        }
        expect(readFileSync(join(directory, projectRoot, "dist/packaged"), "utf8")).toBe("ready");
    });

    // The longest case first: at most five tests run at once.
    it.concurrent.for(["mcp-servers", "default", "shared-ui-components", "smart-filters", "smart-filters-blocks", "viewer"] as const)(
        "restores %s artifacts and invalidates shared configuration, dependencies, and build modes",
        // The MCP case starts 31 real Nx processes and exceeds 100 seconds on Windows CI.
        { timeout: 180_000 },
        async (outputKind, context) => {
            const { directory, write, execAsync } = useDirectory(context);
            write("nx.json", readFileSync(resolve("nx.json"), "utf8"));
            write("scripts/nxCleanCache.mjs", readFileSync(resolve("scripts/nxCleanCache.mjs"), "utf8"));
            const nxPackage = JSON.parse(readFileSync(resolve("node_modules/nx/package.json"), "utf8"));
            write("package.json", JSON.stringify({ private: true, workspaces: ["packages/*", "packages/public/@babylonjs/*"], devDependencies: { nx: nxPackage.version } }));
            const projectRoot = "packages/public/@babylonjs/fixture";
            const defaultArtifacts = [
                "bundle.js",
                "bundle.js.map",
                "bundle.d.ts",
                "dist/index.js",
                "lib/index.js",
                "bin/cli.js",
                "assets/decoder.wasm",
                "wasm/decoder.wasm",
                "wasm/LICENSE",
                "wasm/NOTICE",
                "wasm/LICENSES/codec.txt",
                "src/Shaders/upper.ts",
                "src/effect/shaders/lower.ts",
                "src/material.fragment.ts",
            ];
            const artifacts = {
                default: defaultArtifacts,
                "shared-ui-components": ["index.js", "index.js.map", "index.d.ts", "fluent/icons/icon.svg", "fluent/theme.module.scss"],
                "smart-filters": ["dist/index.js", "src/index.ts", "tsconfig.build.tsbuildinfo"],
                "smart-filters-blocks": ["dist/index.js", "src/index.ts", "tsconfig.build.tsbuildinfo"],
                viewer: ["lib/full/index.js", "lib/lite/index.d.ts", "dist/viewer.js"],
                "mcp-servers": ["dist/babylonjs-mcp-servers.js", "dist/nme-mcp-server.js"],
            }[outputKind];
            const { inputs, outputs } =
                outputKind === "default" ? {} : (JSON.parse(readFileSync(resolve(`packages/public/@babylonjs/${outputKind}/package.json`), "utf8")).nx?.targets?.build ?? {});
            const sourceFiles = {
                default: [],
                "shared-ui-components": [],
                "smart-filters": [],
                "smart-filters-blocks": ["packages/dev/smartFilterBlocks/src/block.ts", "packages/dev/smartFilterBlocks/src/shader.glsl"],
                viewer: ["packages/tools/viewer/src/viewer.ts"],
                "mcp-servers": [
                    ...["flow-graph", "gui", "nge", "nme", "npe", "nrge", "smart-filters"].map((name) => `packages/tools/${name}-mcp-server/src/server.ts`),
                    "packages/tools/mcp-server-core/src/core.ts",
                    "packages/tools/ngeMcpCommon/src/geometry.ts",
                    "packages/tools/snippetLoader/src/snippet.ts",
                ],
            }[outputKind];
            const obsoleteArtifacts =
                outputKind === "default" || outputKind === "shared-ui-components"
                    ? ["obsolete.js", "obsolete.d.ts", "obsolete.js.map", ...(outputKind === "shared-ui-components" ? ["fluent/obsolete.svg", "fluent/obsolete.scss"] : [])]
                    : [];
            write(".gitignore", [".nx", "node_modules", ...[...artifacts, ...obsoleteArtifacts].map((name) => `${projectRoot}/${name}`)].join("\n"));
            write("tsconfig.build.json", "{}");
            write("packages/public/helper.mjs", "export const version = 1;");
            write("packages/tools/rollup.config.mcp.mjs", "export const version = 1;");
            for (const file of sourceFiles) {
                write(file, "export const version = 1;");
            }
            write("packages/dependency/project.json", JSON.stringify({ name: "dependency" }));
            write("packages/dependency/source.ts", "export const value = 1;");
            write(`${projectRoot}/source.ts`, "export const value = 1;");
            write(`${projectRoot}/revision.txt`, "A");
            write(`${projectRoot}/package.json`, JSON.stringify({ name: "fixture", scripts: { build: "node build.cjs", clean: "node clean.cjs" } }));
            write(
                `${projectRoot}/project.json`,
                JSON.stringify({
                    name: "fixture",
                    implicitDependencies: ["dependency"],
                    targets: { build: { executor: "nx:run-commands", inputs, outputs, options: { command: "node build.cjs", cwd: projectRoot } } },
                })
            );
            write(
                `${projectRoot}/build.cjs`,
                `
            const fs = require("node:fs");
            const counter = ${JSON.stringify(join(directory, ".runs"))};
            fs.writeFileSync(counter, String(fs.existsSync(counter) ? Number(fs.readFileSync(counter)) + 1 : 1));
            for (const name of ${JSON.stringify(artifacts)}) {
                fs.mkdirSync(require("node:path").dirname(name), { recursive: true });
                fs.writeFileSync(name, name.endsWith(".wasm") ? Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]) : "expected artifact");
            }
            if (fs.readFileSync("revision.txt", "utf8") === "B") {
                for (const name of ${JSON.stringify(obsoleteArtifacts)}) {
                    fs.mkdirSync(require("node:path").dirname(name), { recursive: true });
                    fs.writeFileSync(name, "obsolete artifact");
                }
            }
        `
            );
            write(`${projectRoot}/clean.cjs`, `for (const name of ${JSON.stringify([...artifacts, ...obsoleteArtifacts])}) require("node:fs").rmSync(name, { force: true });`);
            symlinkSync(resolve("node_modules"), join(directory, "node_modules"), process.platform === "win32" ? "junction" : "dir");
            const run = async (mode = "") =>
                await execAsync(process.execPath, [resolve("node_modules/nx", nxPackage.bin.nx), "run", "fixture:build"], {
                    cwd: directory,
                    encoding: "utf8",
                    env: {
                        ...process.env,
                        NX_DAEMON: "false",
                        NX_TUI: "false",
                        NX_ISOLATE_PLUGINS: "false",
                        NX_CACHE_DIRECTORY: join(directory, ".nx/cache"),
                        NX_WORKSPACE_DATA_DIRECTORY: join(directory, ".nx/workspace-data"),
                        ROLLUP_MODE: mode,
                    },
                });
            const count = () => Number(readFileSync(join(directory, ".runs"), "utf8"));
            await run();
            await run();
            expect(count()).toBe(1);
            for (const name of artifacts) {
                rmSync(join(directory, projectRoot, name));
            }
            await run();
            expect(count()).toBe(1);
            for (const name of artifacts) {
                expect(readFileSync(join(directory, projectRoot, name))).toEqual(
                    name.endsWith(".wasm") ? Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]) : Buffer.from("expected artifact")
                );
            }
            write("packages/public/helper.mjs", "export const version = 2;");
            await run();
            expect(count()).toBe(2);
            write("tsconfig.build.json", '{"compilerOptions":{"strict":true}}');
            await run();
            expect(count()).toBe(3);
            write("packages/dependency/source.ts", "export const value = 2;");
            await run();
            expect(count()).toBe(4);
            write(`${projectRoot}/source.ts`, "export const value = 2;");
            await run();
            expect(count()).toBe(5);
            await run("production");
            expect(count()).toBe(6);
            let expectedRuns = 6;
            for (const file of sourceFiles) {
                write(file, "export const version = 2;");
                await run("production");
                expect(count(), file).toBe(++expectedRuns);
                await run("production");
                expect(count(), file).toBe(expectedRuns);
            }
            write(`${projectRoot}/revision.txt`, "B");
            await run("production");
            expect(count()).toBe(++expectedRuns);
            for (const name of obsoleteArtifacts) {
                expect(readFileSync(join(directory, projectRoot, name), "utf8")).toBe("obsolete artifact");
            }
            write(`${projectRoot}/revision.txt`, "A");
            await run("production");
            expect(count()).toBe(expectedRuns);
            for (const name of obsoleteArtifacts) {
                expect(() => readFileSync(join(directory, projectRoot, name)), name).toThrow();
            }
            write("packages/tools/rollup.config.mcp.mjs", "export const version = 2;");
            await run("production");
            expect(count()).toBe(expectedRuns + 1);
        }
    );
});
