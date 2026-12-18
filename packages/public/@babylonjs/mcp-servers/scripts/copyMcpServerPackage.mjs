import { chmod, copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpServerCatalog } from "./mcpServerCatalog.mjs";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = join(packageRoot, "../../../..");
const serverId = process.argv[2];
const server = mcpServerCatalog.find((candidate) => candidate.id === serverId);

if (!server) {
    throw new Error(`Unknown MCP server: ${serverId}`);
}

// Copy from the aggregate package's dist, which Nx caches and restores, rather than from the
// private workspace's dist, which is not part of the aggregate's cached outputs.
const sourceDirectory = join(packageRoot, "dist");
const distDirectory = join(repositoryRoot, "packages/public", server.publicPackageName, "dist");

await mkdir(distDirectory, { recursive: true });
for (const fileName of [server.outputName, `${server.outputName}.map`]) {
    await copyFile(join(sourceDirectory, fileName), join(distDirectory, fileName));
}
await chmod(join(distDirectory, server.outputName), 0o755);
