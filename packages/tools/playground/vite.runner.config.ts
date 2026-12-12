import { defineConfig } from "vite";
import path from "path";

export default defineConfig({
    root: path.resolve(__dirname, "next"),
    envDir: __dirname,
    base: "./",
    publicDir: false,
    resolve: {
        alias: { core: path.resolve(__dirname, "../../dev/core/dist") },
    },
    build: {
        outDir: path.resolve(__dirname, "dist/runner"),
        emptyOutDir: true,
        rollupOptions: {
            input: path.resolve(__dirname, "next/runner.html"),
        },
    },
});
