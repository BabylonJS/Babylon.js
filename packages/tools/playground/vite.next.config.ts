import { defineConfig } from "vite";
import path from "path";
// @ts-ignore -- untyped JS helper
import { commonDevViteConfiguration } from "../../public/viteToolsHelper.mjs";

// Opt-in preview of the next Playground, built beside the legacy app.
// Unlike vite.config.ts, it bundles the pure core utilities it imports instead of
// reading them from the CDN-loaded BABYLON global, so it never depends on UMD.
// It writes only to dist/next and dist/next-assets and must not alter legacy output.
const base = commonDevViteConfiguration({
    port: parseInt(process.env.PLAYGROUND_NEXT_PORT ?? "1339"),
    aliases: {
        // The standalone preview must use the current codec even when its dist is stale.
        "@tools/snippet-loader": path.resolve("../snippetLoader/src/index.ts"),
        core: path.resolve("../../dev/core/dist"),
        "shared-ui-components": path.resolve("../../dev/sharedUiComponents/src"),
    },
    publicDir: false,
});

export default defineConfig(({ mode }) => ({
    ...base,
    build: {
        ...base.build,
        emptyOutDir: false,
        assetsDir: "next-assets",
        rollupOptions: {
            ...base.build?.rollupOptions,
            input: {
                next: path.resolve(__dirname, "next/index.html"),
                ...(mode !== "production-release" && { runner: path.resolve(__dirname, "next/runner.html") }),
            },
        },
    },
    server: {
        ...base.server,
        open: "/next/",
    },
    define: {
        // Lets the standalone preview link to the legacy dev server, parsing PLAYGROUND_PORT exactly as vite.config.ts does.
        "import.meta.env.PLAYGROUND_LEGACY_PORT": JSON.stringify(String(parseInt(process.env.PLAYGROUND_PORT ?? "1338"))),
    },
}));
