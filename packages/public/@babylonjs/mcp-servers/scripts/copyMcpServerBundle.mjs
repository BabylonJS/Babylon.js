import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function copyMcpServerBundleAsync(repositoryRoot, destinationDirectory, server) {
    const sourceFile = join(repositoryRoot, server.privateWorkspacePath, "dist/index.js");
    const sourceMapFile = join(repositoryRoot, server.privateWorkspacePath, "dist/index.js.map");
    const destinationFile = join(destinationDirectory, server.outputName);
    const destinationMapFile = `${destinationFile}.map`;
    const destinationMapName = `${server.outputName}.map`;

    const source = await readFile(sourceFile, "utf8");
    await writeFile(destinationFile, source.replace(/sourceMappingURL=index\.js\.map\s*$/u, `sourceMappingURL=${destinationMapName}`));
    await chmod(destinationFile, 0o755);

    const sourceMap = JSON.parse(await readFile(sourceMapFile, "utf8"));
    sourceMap.file = server.outputName;
    await writeFile(destinationMapFile, `${JSON.stringify(sourceMap)}\n`);
}
