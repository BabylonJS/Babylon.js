import { readFile } from "node:fs/promises";
import path from "node:path";

import { type Page } from "@playwright/test";

const LocalEsmDirectory = path.resolve(__dirname, "../../../../..", ".snapshot/esm");

export function IsLocalEsmBundleFile(file: string, bundleFiles: ReadonlySet<string>): boolean {
    return bundleFiles.has(file);
}

async function GetLocalBundleFilesAsync(): Promise<ReadonlySet<string> | undefined> {
    try {
        const manifestFile = path.join(LocalEsmDirectory, "manifest.json");
        const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as { bundles?: { file?: unknown }[] };
        return new Set(["manifest.json", ...(manifest.bundles ?? []).map(({ file }) => file).filter((file): file is string => typeof file === "string")]);
    } catch {
        return undefined;
    }
}

/**
 * Selects the ESM bundles produced for the current snapshot, with a local fallback for development.
 * @param page Playwright page that will load the bundles.
 * @param routeBaseUrl Same-origin URL prefix to use for local bundle routes.
 * @returns Browser-loadable bundle base URL, or undefined when no bundle source exists.
 */
export async function MountEsmBundlesAsync(page: Page, routeBaseUrl: string): Promise<string | undefined> {
    const snapshot = process.env.SNAPSHOT;
    const playgroundBaseUrl = process.env.PLAYGROUND_BASE_URL;
    if (snapshot && playgroundBaseUrl) {
        const deployedUrl = new URL(playgroundBaseUrl.replace(/\/?$/u, "/"));
        deployedUrl.pathname = deployedUrl.pathname.replace("/PLAYGROUND/", "/") + "esm/";
        const deployedBaseUrl = deployedUrl.href;
        const response = await page.request.get(new URL("manifest.json", deployedBaseUrl).href);
        if (response.ok()) {
            return deployedBaseUrl;
        }
        throw new Error(`The deployed ESM bundle graph is unavailable at '${deployedBaseUrl}'.`);
    }

    const localBundleFiles = await GetLocalBundleFilesAsync();
    if (!localBundleFiles) {
        return undefined;
    }

    const baseUrl = routeBaseUrl.replace(/\/*$/u, "/");
    await page.route(`${baseUrl}*`, async (route) => {
        const file = decodeURIComponent(new URL(route.request().url()).pathname.slice(new URL(baseUrl).pathname.length));
        if (!IsLocalEsmBundleFile(file, localBundleFiles)) {
            await route.abort("blockedbyclient");
            return;
        }
        try {
            await route.fulfill({
                contentType: file === "manifest.json" ? "application/json" : "application/javascript",
                body: await readFile(path.join(LocalEsmDirectory, file)),
            });
        } catch {
            await route.abort("failed");
        }
    });
    return baseUrl;
}
