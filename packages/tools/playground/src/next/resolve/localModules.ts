/**
 * Finds the browser import path for an authored relative import.
 * @param fromPath Path of the importing file.
 * @param specifier Authored relative import.
 * @param hasModule Tests whether a path names an executable file.
 * @returns The original or rewritten specifier, or undefined if no file matches.
 */
export function ResolveLocalSpecifier(fromPath: string, specifier: string, hasModule: (path: string) => boolean): string | undefined {
    const parts = fromPath.split("/");
    parts.pop();
    for (const part of specifier.split("/")) {
        if (!part || part === ".") {
            continue;
        }
        if (part === "..") {
            if (!parts.length) {
                return undefined;
            }
            parts.pop();
        } else {
            parts.push(part);
        }
    }

    const path = parts.join("/");
    if (hasModule(path)) {
        return specifier;
    }

    const extensions = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"];
    const substitution = specifier.endsWith(".js") ? [".ts", ".tsx"] : specifier.endsWith(".jsx") ? [".tsx"] : specifier.endsWith(".mjs") ? [".mts"] : [];
    for (const extension of substitution) {
        if (hasModule(path.slice(0, path.lastIndexOf(".")) + extension)) {
            return specifier.slice(0, specifier.lastIndexOf(".")) + extension;
        }
    }
    for (const extension of extensions) {
        if (!specifier.endsWith("/") && hasModule(path + extension)) {
            return specifier + extension;
        }
    }
    for (const extension of extensions) {
        const index = `index${extension}`;
        if (hasModule(path ? `${path}/${index}` : index)) {
            return `${specifier.replace(/\/+$/, "")}/index${extension}`;
        }
    }
    return undefined;
}

/**
 * Checks whether a specifier is relative to the importing local source file.
 * @param specifier Authored import.
 * @returns True for relative paths.
 */
export function IsRelativeImport(specifier: string): boolean {
    return specifier.startsWith("./") || specifier.startsWith("../");
}
