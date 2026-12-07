/**
 * Checks for a normalized file path relative to the project root.
 * @param path - The source file path.
 * @returns Whether the path contains only project-relative segments.
 */
export function IsProjectRelativePath(path: string): boolean {
    return !/[:\\]/.test(path) && path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}
