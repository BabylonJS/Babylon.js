import { test, type Page } from "@playwright/test";

const productionCdnHostName = "cdn.babylonjs.com";

const compareVersions = (a: string, b: string): number => {
    const parse = (version: string) => version.split(/[.-]/, 3).map((part) => parseInt(part, 10) || 0);
    const [aParts, bParts] = [parse(a), parse(b)];
    for (let i = 0; i < 3; i++) {
        if (aParts[i] !== bParts[i]) {
            return (aParts[i] ?? 0) - (bParts[i] ?? 0);
        }
    }
    return 0;
};

/**
 * Skips the current test when it runs against a Babylon.js build published on the production CDN that predates the fix it tests.
 * The nightly suites run the repository's tests against the production CDN, so a test of a fix would fail there until a release
 * includes the fix. Pull request snapshots and local builds always run the test, and so does the nightly once a later release is published.
 * @param page a page that has loaded Babylon.js
 * @param lastVersionWithoutFix the last published version that does not include the fix
 */
export const skipOnPublishedBuildsUpToAsync = async (page: Page, lastVersionWithoutFix: string): Promise<void> => {
    const cdnBaseUrl = process.env.CDN_BASE_URL;
    if (!cdnBaseUrl || !URL.canParse(cdnBaseUrl) || new URL(cdnBaseUrl).hostname !== productionCdnHostName) {
        return;
    }
    const version = await page.evaluate(() => window.BABYLON.Engine.Version);
    test.skip(compareVersions(version, lastVersionWithoutFix) <= 0, `Babylon.js ${version} on the production CDN predates the fix this tests`);
};
