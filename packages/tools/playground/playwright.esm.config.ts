import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "./test",
    testMatch: "esmBundles.test.ts",
    timeout: 60_000,
    use: {
        headless: true,
    },
});
