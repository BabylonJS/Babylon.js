import * as path from "path";
import * as fs from "fs";

import { test, expect, type Page } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { FetchSnippet, ParseSnippetResponse, CreateTypeScriptTranspiler, PlaygroundDocumentRequiresPreviewError, type IPlaygroundSnippetResult } from "@tools/snippet-loader";
import { type WebGPUEngineOptions } from "core/Engines/webgpuEngine";
import * as ts from "typescript";

// Reusable TypeScript transpiler for TS→JS conversion on the Node side
const tsTranspile = CreateTypeScriptTranspiler(ts);

type ScreenshotOptions = { threshold: number; maxDiffPixelRatio: number };
type BrowserHooks = { beforeScene?: (page: Page) => Promise<void>; beforeRender?: (page: Page) => Promise<void> };

export interface VisualizationAdapter {
    onConsole(listener: (message: unknown) => void): () => void;
    initializeEngine(options: Parameters<typeof evaluateInitEngineForVisualization>[0]): Promise<unknown>;
    beforeScene(backgroundColor?: string): Promise<void>;
    prepareScene(options: Parameters<typeof evaluatePrepareScene>[0]): Promise<unknown>;
    render(options: Parameters<typeof evaluateRenderSceneForVisualization>[0]): Promise<void>;
    expectScreenshot(name: string, options: ScreenshotOptions): Promise<void>;
}

/**
 * Strips ES module syntax (import/export) from code so it can be eval'd
 * in a browser context where BABYLON is available as a UMD global.
 */
function stripModuleSyntax(code: string): string {
    return (
        code
            // import ... from '...' (handles multi-line imports where { } spans multiple lines)
            .replace(/^\s*import\b[\s\S]*?\bfrom\s+['"][^'"]*['"]\s*;?\s*$/gm, "")
            // Side-effect imports: import '...'
            .replace(/^\s*import\s+['"][^'"]*['"]\s*;?\s*$/gm, "")
            // export default <identifier>;
            .replace(/^\s*export\s+default\s+\w+\s*;?\s*$/gm, "")
            // export default before function/class → keep the declaration
            .replace(/^\s*export\s+default\s+(?=(?:async\s+)?function\b|class\b)/gm, "")
            // export before declarations → keep the declaration
            .replace(/^\s*export\s+(?=const\b|let\b|var\b|(?:async\s+)?function\b|class\b)/gm, "")
            // export { ... } [from '...']
            .replace(/^\s*export\s*\{[^}]*\}(?:\s*from\s*['"][^'"]*['"])?\s*;?\s*$/gm, "")
            // export * from '...'
            .replace(/^\s*export\s*\*\s*(?:from\s*['"][^'"]*['"])?\s*;?\s*$/gm, "")
    );
}

/**
 * Detects the scene entry function call expression from code content.
 * Mirrors the snippet loader's detection logic for eval-based execution.
 */
function detectSceneCall(code: string): string {
    // Playground class pattern: class Playground { static CreateScene(...) { } }
    if (/class\s+Playground\b/.test(code) && /\bCreateScene\b/.test(code)) {
        return "Playground.CreateScene(engine, canvas)";
    }
    if (/\bdelayCreateScene\b/.test(code)) return "delayCreateScene(engine)";
    if (/\bdelayLoadScene\b/.test(code)) return "delayLoadScene(engine)";
    // Check for CreateScene (capital C) only if there's no lowercase createScene
    if (/\bCreateScene\b/.test(code) && !/\bcreateScene\b/.test(code)) return "CreateScene(engine)";
    return "createScene(engine)";
}

interface PreloadedSnippet {
    code: string;
    sceneCall: string;
}

/**
 * Pre-fetches and parses a playground snippet on the Node side using the snippet loader.
 * Returns eval-ready code with module syntax stripped, suitable for direct evaluation
 * in the browser context where BABYLON is available as a UMD global.
 *
 * @param playgroundId - The playground snippet ID (e.g. "#ABC123#1").
 * @param snippetUrl - The snippet server URL.
 * @returns The eval-ready code and the scene function call expression.
 */
async function preloadSnippetCode(playgroundId: string, snippetUrl: string): Promise<PreloadedSnippet> {
    // Normalize playground ID format
    if (playgroundId[0] !== "#" || playgroundId.indexOf("#", 1) === -1) {
        playgroundId += "#0";
    }

    const response = await FetchSnippet(playgroundId, snippetUrl);
    const result = await ParseSnippetResponse(response, playgroundId, {
        moduleFormat: "esm",
        // Only transpile TS files; pass JS through unchanged to avoid unnecessary overhead
        transpile: (source, fileName) => (/\.tsx?$/i.test(fileName) ? tsTranspile(source, fileName) : source),
    });

    if (result.type !== "playground") {
        throw new Error(`Snippet ${playgroundId} is not a playground snippet (got type: "${result.type}")`);
    }

    const pgResult = result as IPlaygroundSnippetResult;

    // Use jsFiles which contains properly transpiled JS (TS→JS done, ESM syntax preserved)
    const entryName = pgResult.manifest?.entry?.replace(/\.tsx?$/i, ".js") ?? "index.js";
    let code = pgResult.jsFiles[entryName] ?? pgResult.executedCode;

    // Strip module syntax for eval execution in the browser
    code = stripModuleSyntax(code);

    return { code, sceneCall: detectSceneCall(code) };
}

export const evaluatePlaywrightVisTests = async (
    engineType = "webgl2",
    testFileName = "config",
    debug = false,
    debugWait = false,
    logToConsole = true,
    logToFile = false,
    optionalStateChanges?: BrowserHooks,
    dimensions?: { width?: number; height?: number }
) => {
    debug = process.env.DEBUG === "true" || debug;
    registerVisualizationTests({
        engineType,
        createAdapter: (getBaseUrl) => createBrowserVisualizationAdapter(engineType, getBaseUrl, optionalStateChanges, dimensions),
        testFileName,
        logToConsole,
        logToFile,
    });
};

export function registerVisualizationTests({
    engineType,
    createAdapter,
    testFileName = "config",
    logToConsole = true,
    logToFile = false,
}: {
    engineType: string;
    createAdapter: (getBaseUrl: () => string) => VisualizationAdapter;
    testFileName?: string;
    logToConsole?: boolean;
    logToFile?: boolean;
}): void {
    const timeout = process.env.TIMEOUT ? +process.env.TIMEOUT : 100000;

    if (process.env.TEST_FILENAME) {
        testFileName = process.env.TEST_FILENAME;
    }

    if (process.env.LOG_TO_CONSOLE) {
        logToConsole = process.env.LOG_TO_CONSOLE === "true";
    }

    const configPath = process.env.CONFIG_PATH || path.resolve(__dirname, "../visualization", testFileName + ".json");
    // load the config
    const rawJsonData = fs.readFileSync(configPath, "utf8");
    const config = JSON.parse(rawJsonData.replace(/^\uFEFF/, ""));

    const logPath = path.resolve(__dirname, `${testFileName}_${engineType}_log.txt`);

    const excludeRegexArray = process.env.EXCLUDE_REGEX_ARRAY ? process.env.EXCLUDE_REGEX_ARRAY.split(",") : [];

    // AFFECTED_TAGS filtering: when set, only run tests whose dependsOn overlaps with affected tags.
    // If not set or "ALL", run everything. If "NONE", skip all tests.
    const affectedTagsEnv = process.env.AFFECTED_TAGS;
    const affectedTagSet = affectedTagsEnv && affectedTagsEnv !== "ALL" && affectedTagsEnv !== "NONE" ? new Set(affectedTagsEnv.split(",")) : null;

    let tests: any[] = config.tests.filter((test: any) => {
        const externallyExcluded = excludeRegexArray.some((regex) => {
            const re = new RegExp(regex, "i");
            return re.test(test.title);
        });
        return !(externallyExcluded || test.excludeFromAutomaticTesting || (test.excludedEngines && test.excludedEngines.includes(engineType)));
    });

    // Apply tag-based filtering when AFFECTED_TAGS is set
    if (affectedTagsEnv === "NONE") {
        console.log("AFFECTED_TAGS=NONE — skipping all visualization tests");
        tests = [];
    } else if (affectedTagSet) {
        const beforeCount = tests.length;
        tests = tests.filter((test: any) => {
            // Tests without dependsOn always run (conservative default)
            if (!test.dependsOn || test.dependsOn.length === 0) {
                return true;
            }
            return test.dependsOn.some((tag: string) => affectedTagSet.has(tag));
        });
        console.log(`AFFECTED_TAGS filtering: ${beforeCount} → ${tests.length} tests (tags: ${affectedTagsEnv})`);
    }

    // Validate dependsOn tags against tagMap if available
    const tagMapPath = path.resolve(__dirname, "../visualization/tagMap.json");
    if (fs.existsSync(tagMapPath)) {
        try {
            const tagMap = JSON.parse(fs.readFileSync(tagMapPath, "utf8"));
            const validTags = new Set<string>(tagMap.tags);
            for (const test of config.tests) {
                if (test.dependsOn) {
                    for (const tag of test.dependsOn) {
                        if (!validTags.has(tag)) {
                            console.warn(`[WARN] Unknown tag "${tag}" in dependsOn for test "${test.title}"`);
                        }
                    }
                }
            }
        } catch {
            // Ignore tagMap read errors — validation is optional
        }
    }

    function log(msg: unknown, title?: string) {
        const titleToLog = title ? `[${title}]` : "";
        if (logToConsole) {
            console.log(titleToLog, msg);
        }
        if (logToFile) {
            fs.appendFileSync(logPath, titleToLog + " " + msg + "\n", "utf8");
        }
    }

    const getConfig = () => getGlobalConfig({ root: config.root, usesDevHost: false });
    const adapter = createAdapter(() => getConfig().baseUrl);

    for (const testCase of tests) {
        if (testCase.excludeFromAutomaticTesting) {
            continue;
        }
        if (testCase.excludedEngines && testCase.excludedEngines.indexOf(engineType) !== -1) {
            continue;
        }
        test(testCase.title, async () => {
            const stopLogging = adapter.onConsole((msg) => log(msg, testCase.title));
            try {
                console.log("Running test: " + testCase.title, ". Meta: ", testCase.playgroundId || testCase.scriptToRun || testCase.sceneFilename);
                test.setTimeout(timeout);

                // Initialize engine with per-test options from the test case config
                const renderer = await adapter.initializeEngine({
                    engineName: engineType,
                    useLargeWorldRendering: testCase.useLargeWorldRendering ?? false,
                    useReverseDepthBuffer: testCase.useReverseDepthBuffer ?? "false",
                    useNDCHalfZRange: testCase.useNDCHalfZRange,
                    useNonCompatibilityMode: testCase.useNonCompatibilityMode ?? "false",
                    baseUrl: getConfig().baseUrl,
                });
                log(renderer);
                await adapter.beforeScene(testCase.canvasBackgroundColor);

                // Pre-load snippet code on the Node side using the snippet loader
                let snippetCode: string | undefined;
                let snippetSceneCall: string | undefined;
                if (testCase.playgroundId) {
                    try {
                        const preloaded = await preloadSnippetCode(testCase.playgroundId, getConfig().snippetUrl);
                        snippetCode = preloaded.code;
                        snippetSceneCall = preloaded.sceneCall;
                    } catch (e) {
                        if (e instanceof PlaygroundDocumentRequiresPreviewError) {
                            throw e;
                        }
                        console.warn(`Failed to preload snippet ${testCase.playgroundId}, falling back to scene runtime fetch:`, e);
                    }
                }

                await adapter.prepareScene({
                    sceneMetadata: { ...testCase, snippetCode, snippetSceneCall },
                    globalConfig: getConfig(),
                });
                const renderCount = testCase.renderCount || 1;
                await adapter.render({ renderCount, continueRenderingOnDone: !!testCase.continueRenderingOnDone });
                const screenshotName = (testCase.referenceImage || testCase.title).replace(".png", "") + ".png";
                await adapter.expectScreenshot(screenshotName, {
                    threshold: process.env.SCREENSHOT_THRESHOLD ? +process.env.SCREENSHOT_THRESHOLD : 0.035,
                    maxDiffPixelRatio: (testCase.errorRatio || (process.env.SCREENSHOT_MAX_PIXEL ? +process.env.SCREENSHOT_MAX_PIXEL : 1.1)) / 100,
                });
            } finally {
                stopLogging();
            }
        });
    }
}

function createBrowserVisualizationAdapter(
    engineType: string,
    getBaseUrl: () => string,
    hooks?: BrowserHooks,
    dimensions?: { width?: number; height?: number }
): VisualizationAdapter {
    let page: Page;
    test.beforeAll(async ({ browser }) => {
        page = await browser.newPage();
        await page.setViewportSize({ width: dimensions?.width || 600, height: dimensions?.height || 400 });
        await page.goto(`${getBaseUrl()}/empty.html`, { timeout: 0 });
        await page.waitForSelector("#babylon-canvas", { timeout: 20000 });
        await page.waitForFunction(() => window.BABYLON);
        page.setDefaultTimeout(0);
    });
    test.afterAll(async () => {
        await page?.close();
    });
    test.beforeEach(async () => {
        await page.evaluate(() => {
            if (window.scene && window.scene.dispose) {
                window.scene.dispose();
                window.scene = null;
                window.engine && window.engine.dispose();
                window.engine = null;
            }
        });
    });
    test.afterEach(async () => {
        if (page) {
            await page.evaluate(() => {
                if (window.scene && window.scene.dispose) {
                    window.scene.dispose();
                }
                window.scene = null;
                if (window.engine && window.engine.dispose) {
                    window.engine.dispose();
                }
                window.engine = null;
            });
        }
    });

    return {
        onConsole(listener) {
            page.on("console", listener);
            return () => page.off("console", listener);
        },
        async initializeEngine(options) {
            const result = await page.evaluate(evaluateInitEngineForVisualization, options);
            if (options.useNDCHalfZRange) {
                test.skip(!result.clipControlSupported, "This WebGL context does not support EXT_clip_control.");
                expect(result.isNDCHalfZRange).toBe(true);
            }
            return result.renderer;
        },
        async beforeScene(backgroundColor) {
            await page.evaluate((color) => {
                if (color) {
                    window.canvas?.style.setProperty("background-color", color, "important");
                } else {
                    window.canvas?.style.removeProperty("background-color");
                }
            }, backgroundColor);
            await hooks?.beforeScene?.(page);
        },
        prepareScene: (options) => page.evaluate(evaluatePrepareScene, options),
        async render(options) {
            await hooks?.beforeRender?.(page);
            expect(await page.evaluate(evaluateRenderSceneForVisualization, options)).toBeTruthy();
            if (engineType.startsWith("webgl")) {
                expect(await page.evaluate(evaluateIsGLError)).toBe(false);
            }
        },
        expectScreenshot: (name, options) => expect(page).toHaveScreenshot(name, { timeout: 7000, ...options }),
    };
}

/* eslint-disable @typescript-eslint/naming-convention */
declare const BABYLON: typeof window.BABYLON;

export const evaluateInitEngineForVisualization = async (
    {
        engineName,
        useLargeWorldRendering,
        useReverseDepthBuffer,
        useNDCHalfZRange,
        useNonCompatibilityMode,
        baseUrl,
    }: {
        engineName: string;
        useLargeWorldRendering: boolean;
        useReverseDepthBuffer: string | number;
        useNDCHalfZRange?: boolean;
        useNonCompatibilityMode: string | number;
        baseUrl: string;
    },
    createEngine?: () => NonNullable<typeof window.engine>
) => {
    engineName = engineName ? engineName.toLowerCase() : "webgl2";
    if (window.engine) {
        window.engine.dispose();
        window.engine = null;
    }
    if (engineName === "webgl") {
        engineName = "webgl2";
    }

    BABYLON.SceneLoader.ShowLoadingScreen = false;
    BABYLON.SceneLoader.ForceFullSceneLoadingForIncremental = true;

    BABYLON.DracoDecoder.DefaultConfiguration = {
        wasmUrl: baseUrl + "/draco_wasm_wrapper_gltf.js",
        wasmBinaryUrl: baseUrl + "/draco_decoder_gltf.wasm",
        fallbackUrl: baseUrl + "/draco_decoder_gltf.js",
    };
    BABYLON.MeshoptCompression.Configuration.decoder = {
        url: baseUrl + "/meshopt_decoder.js",
    };
    (BABYLON as any).GLTFValidation.Configuration = {
        url: baseUrl + "/gltf_validator.js",
    };

    (BABYLON.KhronosTextureContainer2.URLConfig as any) = {
        jsDecoderModule: baseUrl + "/babylon.ktx2Decoder.js",
        wasmUASTCToASTC: baseUrl + "/ktx2Transcoders/1/uastc_astc.wasm",
        wasmUASTCToBC7: baseUrl + "/ktx2Transcoders/1/uastc_bc7.wasm",
        wasmUASTCToRGBA_UNORM: baseUrl + "/ktx2Transcoders/1/uastc_rgba8_unorm_v2.wasm",
        wasmUASTCToRGBA_SRGB: baseUrl + "/ktx2Transcoders/1/uastc_rgba8_srgb_v2.wasm",
        jsMSCTranscoder: baseUrl + "/ktx2Transcoders/1/msc_basis_transcoder.js",
        wasmMSCTranscoder: baseUrl + "/ktx2Transcoders/1/msc_basis_transcoder.wasm",
        wasmZSTDDecoder: baseUrl + "/zstddec.wasm",
    };

    BABYLON.BasisToolsOptions.JSModuleURL = baseUrl + "/basisTranscoder/1/basis_transcoder.js";
    BABYLON.BasisToolsOptions.WasmModuleURL = baseUrl + "/basisTranscoder/1/basis_transcoder.wasm";

    BABYLON.NodeMaterial.UseNativeShaderLanguageOfEngine = true;

    window.forceUseReverseDepthBuffer = useReverseDepthBuffer === 1 || useReverseDepthBuffer === "true";
    window.forceUseNonCompatibilityMode = useNonCompatibilityMode === 1 || useNonCompatibilityMode === "true";

    if (!createEngine) {
        window.canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
    }
    if (createEngine) {
        window.engine = createEngine();
    } else if (engineName === "webgpu") {
        const glslangOptions = {
            jsPath: baseUrl + "/glslang/glslang.js",
            wasmPath: baseUrl + "/glslang/glslang.wasm",
        };

        const twgslOptions = {
            jsPath: baseUrl + "/twgsl/twgsl.js",
            wasmPath: baseUrl + "/twgsl/twgsl.wasm",
        };

        const options: WebGPUEngineOptions = {
            enableAllFeatures: true,
            setMaximumLimits: true,
            antialias: false,
            enableGPUDebugMarkers: false,
            useLargeWorldRendering: useLargeWorldRendering,
        };

        const engine = new BABYLON.WebGPUEngine(window.canvas, options);
        engine.enableOfflineSupport = false;
        engine.useReverseDepthBuffer = window.forceUseReverseDepthBuffer;
        engine.compatibilityMode = !window.forceUseNonCompatibilityMode;
        window.engine = engine;

        await engine.initAsync(glslangOptions, twgslOptions);
    } else {
        const engine = new BABYLON.Engine(window.canvas, false, {
            useHighPrecisionFloats: true,
            disableWebGL2Support: engineName === "webgl1" ? true : false,
            forceSRGBBufferSupportState: true,
            failIfMajorPerformanceCaveat: true,
            powerPreference: "high-performance",
            useLargeWorldRendering: useLargeWorldRendering,
            useNDCHalfZRange,
        });
        engine.enableOfflineSupport = false;
        engine.setDitheringState(false);
        engine.useReverseDepthBuffer = window.forceUseReverseDepthBuffer;
        engine.compatibilityMode = !window.forceUseNonCompatibilityMode;
        window.engine = engine;
    }
    window.engine!.renderEvenInBackground = true;
    window.engine!.getCaps().parallelShaderCompile = undefined;

    const win = window as any;
    if (typeof win.HavokPhysics === "function" && typeof win.HK === "undefined") {
        win.HK = await win.HavokPhysics();
    }

    return {
        forceUseReverseDepthBuffer: window.forceUseReverseDepthBuffer,
        forceUseNonCompatibilityMode: window.forceUseNonCompatibilityMode,
        engineName,
        renderer: (window.engine as any)._glRenderer,
        // Only the WebGL engine has a GL context
        clipControlSupported: useNDCHalfZRange && window.engine instanceof BABYLON.Engine && !!window.engine._gl?.getSupportedExtensions()?.includes("EXT_clip_control"),
        isNDCHalfZRange: window.engine?.isNDCHalfZRange,
    };
};

export const evaluatePrepareScene = async ({
    sceneMetadata,
    globalConfig,
    maxSnippetRetries = 5,
}: {
    sceneMetadata: {
        sceneFolder?: string;
        sceneFilename?: string;
        scriptToRun?: string;
        specificRoot?: string;
        replaceUrl?: string;
        rootPath?: string;
        functionToCall?: string;
        replace?: string;
        playgroundId?: string;
        snippetCode?: string;
        snippetSceneCall?: string;
    };
    globalConfig: { root: string; snippetUrl: any; pgRoot: string };
    maxSnippetRetries?: number;
}) => {
    window.seed = 1;
    window.Math.random = function () {
        const x = Math.sin(window.seed++) * 10000;
        return x - Math.floor(x);
    };
    BABYLON.SceneLoader.OnPluginActivatedObservable.clear();
    BABYLON.SceneLoader.ShowLoadingScreen = false;
    BABYLON.SceneLoader.ForceFullSceneLoadingForIncremental = true;
    if (sceneMetadata.sceneFolder) {
        window.scene = await BABYLON.SceneLoader.LoadAsync(globalConfig.root + sceneMetadata.sceneFolder, sceneMetadata.sceneFilename, window.engine);
    } else if (sceneMetadata.playgroundId) {
        if (sceneMetadata.playgroundId[0] !== "#" || sceneMetadata.playgroundId.indexOf("#", 1) === -1) {
            sceneMetadata.playgroundId += "#0";
        }

        const retryTime = 500;
        class UnsupportedDocumentError extends Error {}
        let retry = 0;

        const runSnippet = async function () {
            let code: string;

            if (sceneMetadata.snippetCode) {
                // Use pre-parsed code from the snippet loader (parsed on the Node side)
                code = sceneMetadata.snippetCode;
            } else {
                // Fallback: fetch and parse in the browser (when pre-loading was not available)
                const data = await fetch(globalConfig.snippetUrl + sceneMetadata.playgroundId!.replace(/#/g, "/"));
                const snippet = await data.json();
                const payload = JSON.parse(snippet.jsonPayload);
                const isV3 = (source: string) => {
                    try {
                        return JSON.parse(source)?.formatVersion === 3;
                    } catch {
                        return false;
                    }
                };
                const hasV3Unicode = () => {
                    if (typeof payload.unicode !== "string" || !payload.unicode) {
                        return false;
                    }
                    try {
                        return isV3(new TextDecoder().decode(Uint8Array.from(atob(payload.unicode), (c) => c.charCodeAt(0))));
                    } catch {
                        // This fallback historically reads the plain mirror.
                        return false;
                    }
                };
                if (payload.formatVersion === 3 || isV3(payload.code) || hasV3Unicode()) {
                    throw new UnsupportedDocumentError("V3 Playground documents cannot run in the legacy visualization harness.");
                }
                if (Object.prototype.hasOwnProperty.call(payload, "version")) {
                    const v2Manifest = JSON.parse(payload.code);
                    code = v2Manifest.files[v2Manifest.entry];
                    // Strip module syntax — imports are not needed (BABYLON is a UMD global)
                    code = code
                        .replace(/^\s*import\b[\s\S]*?\bfrom\s+['"][^'"]*['"]\s*;?\s*$/gm, "")
                        .replace(/^\s*import\s+['"][^'"]*['"]\s*;?\s*$/gm, "")
                        .replace(/^\s*export\s+default\s+\w+\s*;?\s*$/gm, "")
                        .replace(/^\s*export\s+default\s+(?=(?:async\s+)?function\b|class\b)/gm, "")
                        .replace(/^\s*export\s+(?=const\b|let\b|var\b|(?:async\s+)?function\b|class\b)/gm, "")
                        .replace(/^\s*export\s*\{[^}]*\}(?:\s*from\s*['"][^'"]*['"])?\s*;?\s*$/gm, "")
                        .replace(/^\s*export\s*\*\s*(?:from\s*['"][^'"]*['"])?\s*;?\s*$/gm, "");
                } else {
                    code = payload.code.toString();
                }
            }

            // Apply playground URL replacements
            code = code
                .replace(/("|')\/textures\//g, "$1" + globalConfig.pgRoot + "/textures/")
                .replace(/("|')textures\//g, "$1" + globalConfig.pgRoot + "/textures/")
                .replace(/\/scenes\//g, globalConfig.pgRoot + "/scenes/")
                .replace(/("|')scenes\//g, "$1" + globalConfig.pgRoot + "/scenes/")
                .replace(/("|')\.\.\/\.\.https/g, "$1" + "https")
                .replace("http://", "https://");

            if (sceneMetadata.replace) {
                const split = sceneMetadata.replace.split(",");
                for (let i = 0; i < split.length; i += 2) {
                    const source = split[i].trim();
                    const destination = split[i + 1].trim();
                    code = code.replace(source, destination);
                }
            }

            // Detect which scene function to call.
            // Pre-loaded snippets provide sceneCall from the snippet loader;
            // for browser-fetched code, detect from the code content.
            let sceneCall = sceneMetadata.snippetSceneCall;
            if (!sceneCall) {
                if (/class\s+Playground\b/.test(code) && /\bCreateScene\b/.test(code)) {
                    sceneCall = "Playground.CreateScene(engine, canvas)";
                } else if (/\bdelayCreateScene\b/.test(code)) {
                    sceneCall = "delayCreateScene(engine)";
                } else if (/\bdelayLoadScene\b/.test(code)) {
                    sceneCall = "delayLoadScene(engine)";
                } else if (/\bCreateScene\b/.test(code) && !/\bcreateScene\b/.test(code)) {
                    sceneCall = "CreateScene(engine)";
                } else {
                    sceneCall = "createScene(engine)";
                }
            }

            const loadedScene = eval(code + "\n" + sceneCall);

            if (loadedScene.then) {
                // Handle if createScene returns a promise
                window.scene = await loadedScene;
            } else {
                window.scene = loadedScene;
            }
        };

        const run = async () => {
            try {
                await runSnippet();
            } catch (e) {
                if (e instanceof UnsupportedDocumentError) {
                    throw e;
                }
                if (retry < maxSnippetRetries) {
                    retry++;
                    // wait for retryTime
                    await new Promise((resolve) => setTimeout(resolve, retryTime));
                    await run();
                } else {
                    console.error(e);
                    throw e;
                }
            }
        };
        await run();
    } else if (sceneMetadata.scriptToRun) {
        if (sceneMetadata.specificRoot) {
            BABYLON.Tools.BaseUrl = globalConfig.root + sceneMetadata.specificRoot;
        }

        const scriptContent = await (await fetch(globalConfig.root + sceneMetadata.scriptToRun)).text();
        let scriptToRun = scriptContent.replace(/..\/..\/assets\//g, globalConfig.root + "/Assets/");
        scriptToRun = scriptToRun.replace(/..\/..\/Assets\//g, globalConfig.root + "/Assets/");
        scriptToRun = scriptToRun.replace(/\/assets\//g, globalConfig.root + "/Assets/");

        if (sceneMetadata.replace) {
            const split = sceneMetadata.replace.split(",");
            for (let i = 0; i < split.length; i += 2) {
                const source = split[i].trim();
                const destination = split[i + 1].trim();
                scriptToRun = scriptToRun.replace(source, destination);
            }
        }

        if (sceneMetadata.replaceUrl) {
            const split = sceneMetadata.replaceUrl.split(",");
            for (let i = 0; i < split.length; i++) {
                const source = split[i].trim();
                const regex = new RegExp(source, "g");
                scriptToRun = scriptToRun.replace(regex, globalConfig.root + sceneMetadata.rootPath + source);
            }
        }

        window.scene = eval(scriptToRun + "\n" + sceneMetadata.functionToCall + "(engine)");
    }
    return true;
};

export const evaluateRenderSceneForVisualization = async ({ renderCount, continueRenderingOnDone }: { renderCount: number; continueRenderingOnDone?: boolean }) => {
    return new Promise((resolve) => {
        if (!window.scene || !window.engine) {
            return resolve(false);
        }
        BABYLON.SceneLoader.ShowLoadingScreen = false;
        window.scene.useConstantAnimationDeltaTime = true;

        window.scene.executeWhenReady(function () {
            if (!window.scene || !window.engine) {
                return resolve(false);
            }
            if (window.scene.activeCamera && (window.scene.activeCamera as any).useAutoRotationBehavior) {
                (window.scene.activeCamera as any).useAutoRotationBehavior = false;
            }
            window.engine.runRenderLoop(function () {
                try {
                    if (renderCount <= 0) {
                        const ready = window.scene!.isReady();
                        if (!ready || !continueRenderingOnDone) {
                            window.engine && window.engine.stopRenderLoop();
                        }
                        if (ready) {
                            if (continueRenderingOnDone) {
                                window.scene && window.scene.render();
                            }
                        } else {
                            console.error("Scene is not ready after rendering is done");
                        }
                        return resolve(ready);
                    } else {
                        (window as any).onRenderCallback && (window as any).onRenderCallback();
                        window.scene && window.scene.render();
                        renderCount--;
                    }
                } catch (e) {
                    window.engine && window.engine.stopRenderLoop();
                    console.error(e);
                    return resolve(false);
                }
            });
        }, true);
    });
};

export const evaluateDisposeSceneForVisualization = async (engineFlags: { forceUseReverseDepthBuffer: boolean; forceUseNonCompatibilityMode: any }) => {
    window.scene && window.scene.dispose();
    window.scene = null;
    if (window.engine) {
        window.engine.setHardwareScalingLevel(1);
        window.engine.useReverseDepthBuffer = engineFlags.forceUseReverseDepthBuffer;
        window.engine.compatibilityMode = !engineFlags.forceUseNonCompatibilityMode;
        if (engineFlags.forceUseReverseDepthBuffer) {
            window.engine.setDepthFunction(BABYLON.Constants.GEQUAL);
        } else {
            window.engine.setDepthFunction(BABYLON.Constants.LEQUAL);
        }

        window.engine.applyStates();
    }

    // engine._deltaTime = 0;
    // engine._fps = 60;
    // engine._performanceMonitor = new BABYLON.PerformanceMonitor();

    BABYLON.UnregisterAllMaterialPlugins();
    return true;
};

export const evaluateIsGLError = async () => {
    try {
        const engine = window.engine;
        // A missing engine reports an error, as reading its context did
        if (!engine) {
            return true;
        }
        // Only the WebGL engine has a GL context
        const gl = engine instanceof BABYLON.Engine ? engine._gl : null;
        return !!gl && gl.getError() !== gl.NO_ERROR;
    } catch (e) {
        return true;
    }
};
