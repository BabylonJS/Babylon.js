/**
 * Rollup plugin that compiles imported SCSS/CSS with `sass` and `lightningcss` and injects the
 * result into `<head>` at runtime (style-loader behavior). `*.module.*` files are CSS Modules:
 * their default export maps local class names to scoped ones, including `composes` references.
 */

import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { transform } from "lightningcss";
import { compile } from "sass";

const StylePattern = /\.(scss|sass|css)$/;
const ModulePattern = /\.module\.(scss|sass|css)$/;
// Forces CSS Modules treatment for files referenced by `composes: x from "file"`.
const ModuleQuery = "?css-module";
const InjectId = "\0babylon-style-inject";

const InjectSource = `export default function styleInject(css) {
    if (!css || typeof document === "undefined") {
        return;
    }
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
}`;

/**
 * @param {{ minify?: boolean }} options Whether to minify the generated CSS.
 * @returns {import("rollup").Plugin} The Rollup plugin.
 */
export function stylesPlugin({ minify = false } = {}) {
    return {
        name: "babylon-styles",
        resolveId(source) {
            if (source === InjectId || source.endsWith(ModuleQuery)) {
                return source;
            }
            return null;
        },
        load(id) {
            if (id === InjectId) {
                return InjectSource;
            }
            if (id.endsWith(ModuleQuery)) {
                return readFileSync(id.slice(0, -ModuleQuery.length), "utf8");
            }
            return null;
        },
        transform(code, id) {
            const isForcedModule = id.endsWith(ModuleQuery);
            const file = isForcedModule ? id.slice(0, -ModuleQuery.length) : id;
            if (!StylePattern.test(file)) {
                return null;
            }

            let css = code;
            if (!file.endsWith(".css")) {
                const result = compile(file, { syntax: file.endsWith(".sass") ? "indented" : "scss" });
                css = result.css;
                for (const url of result.loadedUrls) {
                    if (url.protocol === "file:") {
                        this.addWatchFile(fileURLToPath(url));
                    }
                }
            }

            const isModule = isForcedModule || ModulePattern.test(file);
            // Rules that browsers would reject are dropped (and reported) instead of failing the build.
            const output = transform({ filename: file, code: Buffer.from(css), minify, cssModules: isModule, errorRecovery: true });
            for (const warning of output.warnings) {
                this.warn(`${file}: ${warning.message}`);
            }
            const lines = [`import styleInject from ${JSON.stringify(InjectId)};`];
            const dependencies = new Map();
            const classMap = [];
            for (const [key, value] of Object.entries(output.exports ?? {})) {
                const parts = [JSON.stringify(value.name)];
                for (const reference of value.composes) {
                    if (reference.type === "dependency") {
                        const dependencyId = resolve(dirname(file), reference.specifier) + ModuleQuery;
                        if (!dependencies.has(dependencyId)) {
                            dependencies.set(dependencyId, `__styles${dependencies.size}`);
                            lines.push(`import ${dependencies.get(dependencyId)} from ${JSON.stringify(dependencyId)};`);
                        }
                        parts.push(`${dependencies.get(dependencyId)}[${JSON.stringify(reference.name)}]`);
                    } else {
                        parts.push(JSON.stringify(reference.name));
                    }
                }
                classMap.push(`    ${JSON.stringify(key)}: ${parts.join(' + " " + ')},`);
            }
            lines.push(`styleInject(${JSON.stringify(output.code.toString())});`);
            lines.push(isModule ? `export default {\n${classMap.join("\n")}\n};` : `export default ${JSON.stringify(output.code.toString())};`);
            return { code: lines.join("\n"), map: { mappings: "" } };
        },
    };
}
