import { access, readFile } from "node:fs/promises";
import path from "node:path";

import { type Page } from "@playwright/test";

const LocalEsmDirectory = path.resolve(__dirname, "../../../../..", ".snapshot/esm");

async function HasLocalBundlesAsync(): Promise<boolean> {
    try {
        await access(path.join(LocalEsmDirectory, "manifest.json"));
        return true;
    } catch {
        return false;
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
        deployedUrl.pathname = deployedUrl.pathname.replace("/PLAYGROUND/", "/esm/");
        const deployedBaseUrl = deployedUrl.href;
        const response = await page.request.get(new URL("manifest.json", deployedBaseUrl).href);
        if (response.ok()) {
            return deployedBaseUrl;
        }
    }

    if (!(await HasLocalBundlesAsync())) {
        return undefined;
    }

    const baseUrl = routeBaseUrl.replace(/\/*$/u, "/");
    await page.route(`${baseUrl}*`, async (route) => {
        const file = decodeURIComponent(new URL(route.request().url()).pathname.slice(new URL(baseUrl).pathname.length));
        try {
            await route.fulfill({ contentType: "application/javascript", body: await readFile(path.join(LocalEsmDirectory, file)) });
        } catch {
            await route.abort("failed");
        }
    });
    return baseUrl;
}
