import { readdirSync } from "fs";
import { join, basename, dirname } from "path";
import { styleText } from "util";
import { fileURLToPath } from "url";
import { analyzeMetafile, build } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const shouldAnalyze = process.argv.includes("--analyze");

const files = readdirSync(join(__dirname, "src"));
for (const file of files) {
    if (!file.endsWith(".ts")) {
        continue;
    }

    // TODO: Figure out why this entry uses so much memory when bundling sceneWithInspector.js
    if (file !== "sceneWithInspector.ts") {
        console.log();
        console.log(styleText(["bold", "blue"], `===== Building ${file} =====`));
        const entryName = basename(file, ".ts");
        const result = await build({
            entryPoints: [join(__dirname, "src", file)],
            bundle: true,
            minify: true,
            sourcemap: true,
            platform: "browser",
            format: "iife",
            outfile: join(__dirname, "dist", entryName, "main.js"),
            metafile: shouldAnalyze,
            logLevel: "info",
        });

        if (result.metafile) {
            console.log(await analyzeMetafile(result.metafile));
        }
    }
}
