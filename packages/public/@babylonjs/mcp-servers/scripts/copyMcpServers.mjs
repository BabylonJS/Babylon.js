import { chmod, copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyMcpServerBundleAsync } from "./copyMcpServerBundle.mjs";
import { mcpServerCatalog } from "./mcpServerCatalog.mjs";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = join(packageRoot, "../../../..");
const distDirectory = join(packageRoot, "dist");

await mkdir(distDirectory, { recursive: true });
await copyDispatcherAsync();

for (const server of mcpServerCatalog) {
    await copyMcpServerBundleAsync(repositoryRoot, distDirectory, server);
}

async function copyDispatcherAsync() {
    const dispatcherSource = join(packageRoot, "scripts/babylonjs-mcp-servers.mjs");
    const dispatcherDestination = join(distDirectory, "babylonjs-mcp-servers.js");
    await copyFile(dispatcherSource, dispatcherDestination);
    await chmod(dispatcherDestination, 0o755);
}
