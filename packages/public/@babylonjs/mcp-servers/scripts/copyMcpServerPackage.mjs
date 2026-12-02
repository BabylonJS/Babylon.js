import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyMcpServerBundleAsync } from "./copyMcpServerBundle.mjs";
import { mcpServerCatalog } from "./mcpServerCatalog.mjs";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = join(packageRoot, "../../../..");
const serverId = process.argv[2];
const server = mcpServerCatalog.find((candidate) => candidate.id === serverId);

if (!server) {
    throw new Error(`Unknown MCP server: ${serverId}`);
}

const publicPackageDirectory = join(repositoryRoot, "packages/public", server.publicPackageName);
const distDirectory = join(publicPackageDirectory, "dist");

await mkdir(distDirectory, { recursive: true });
await copyMcpServerBundleAsync(repositoryRoot, distDirectory, server);
