import * as fs from "fs";
import * as path from "path";
import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** The playground's amiga.jpg, served locally so the test does not depend on the asset host. */
const JpegUrl = "/textureCloneFormat/amiga.jpg";

/**
 * Clones a JPEG texture loaded on WebGL2, serializes the clone, and parses it on the given engine.
 * WebGL2 loads a JPEG requested without a format as RGB, a format WebGPU does not have: a clone that serialized that format as
 * requested could not be parsed on WebGPU.
 * @param engineName the engine that parses the serialized clone
 */
export const evaluateTextureCloneFormatTests = (engineName: "webgl2" | "webgpu") => {
    test(`A clone of a JPEG texture loaded on WebGL2 serializes no format and parses on ${engineName}`, async ({ page }) => {
        const jpeg = fs.readFileSync(path.resolve(__dirname, "../../../playground/public/textures/amiga.jpg"));
        await page.route("**" + JpegUrl, async (route) => await route.fulfill({ contentType: "image/jpeg", body: jpeg }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const result = await page.evaluate(async (url) => {
                const B = window.BABYLON;
                const loaded = async (texture: InstanceType<typeof B.Texture>) => {
                    if (texture.isReady()) {
                        return;
                    }
                    await new Promise<void>((resolve, reject) => {
                        const timeout = setTimeout(() => reject(new Error("the texture did not load")), 10000);
                        const errorObserver = B.Texture.OnTextureLoadErrorObservable.add((failed) => {
                            if (failed === texture) {
                                // a format WebGPU does not have makes the upload throw, which fails the load with that exception
                                const { message, exception } = failed.errorObject ?? {};
                                done(new Error([message, exception?.message ?? exception].filter(Boolean).join(": ") || "the texture failed to load"));
                            }
                        });
                        const done = (error?: Error) => {
                            clearTimeout(timeout);
                            B.Texture.OnTextureLoadErrorObservable.remove(errorObserver);
                            if (error) {
                                reject(error);
                            } else {
                                resolve();
                            }
                        };
                        texture.onLoadObservable.addOnce(() => done());
                    });
                };

                // Load the JPEG and clone it on WebGL2.
                const producer = new B.Engine(document.createElement("canvas"));
                let sourceFormat: number;
                let serialized: any;
                try {
                    const producerScene = new B.Scene(producer);
                    const source = new B.Texture(new URL(url, location.href).href, producerScene);
                    await loaded(source);
                    sourceFormat = source.textureFormat;
                    const clone = source.clone();
                    await loaded(clone);
                    serialized = JSON.parse(JSON.stringify(clone.serialize()));
                } finally {
                    producer.dispose();
                }

                // Parse the clone on the engine under test.
                const scene = new B.Scene(window.engine!);
                let parseError: string | null = null;
                let parsedSize: { width: number; height: number } | null = null;
                try {
                    const parsed = B.Texture.Parse(serialized, scene, "") as InstanceType<typeof B.Texture>;
                    await loaded(parsed);
                    parsedSize = parsed.getSize();
                } catch (e) {
                    parseError = String((e as Error)?.message ?? e);
                }
                return { sourceFormat, serializedFormat: "format" in serialized ? serialized.format : "absent", parseError, parsedSize };
            }, JpegUrl);

            // WebGL2 gave the JPEG an RGB texture, which the clone requested on master.
            expect(result.sourceFormat).toBe(4 /* Constants.TEXTUREFORMAT_RGB */);
            expect.soft(result.serializedFormat).toBe("absent");
            expect.soft(result.parseError).toBeNull();
            expect(result.parsedSize).toEqual({ width: 128, height: 128 });
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
};
