const fs = require("fs");
const path = require("path");
const glob = require("glob");

const readJsonManifest = (filePath) => {
    let contents;
    try {
        contents = fs.readFileSync(filePath, "utf8");
    } catch (error) {
        throw new Error(`Could not read manifest ${filePath}`, { cause: error });
    }

    try {
        return JSON.parse(contents);
    } catch (error) {
        throw new Error(`Malformed manifest ${filePath}: invalid JSON`, { cause: error });
    }
};

const synchronizeMcpRegistryManifest = (packageJson, serverJson, packageJsonPath = "package.json", serverJsonPath = "server.json") => {
    if (!packageJson || typeof packageJson !== "object" || Array.isArray(packageJson)) {
        throw new Error(`Malformed manifest ${packageJsonPath}: expected a JSON object`);
    }
    if (typeof packageJson.name !== "string" || packageJson.name.length === 0) {
        throw new Error(`Malformed manifest ${packageJsonPath}: expected a package name`);
    }
    if (typeof packageJson.version !== "string" || packageJson.version.length === 0) {
        throw new Error(`Malformed manifest ${packageJsonPath}: expected a package version`);
    }
    if (!serverJson || typeof serverJson !== "object" || Array.isArray(serverJson)) {
        throw new Error(`Malformed manifest ${serverJsonPath}: expected a JSON object`);
    }
    if (typeof serverJson.version !== "string") {
        throw new Error(`Malformed manifest ${serverJsonPath}: expected a top-level version`);
    }
    if (!Array.isArray(serverJson.packages)) {
        throw new Error(`Malformed manifest ${serverJsonPath}: expected a packages array`);
    }

    if (serverJson.packages.length !== 1) {
        throw new Error(`Malformed manifest ${serverJsonPath}: expected exactly one package entry`);
    }

    const [packageEntry] = serverJson.packages;
    if (!packageEntry || typeof packageEntry !== "object" || Array.isArray(packageEntry)) {
        throw new Error(`Malformed manifest ${serverJsonPath}: expected the package entry to be a JSON object`);
    }
    if (typeof packageEntry.version !== "string") {
        throw new Error(`Malformed manifest ${serverJsonPath}: expected a package entry version`);
    }
    if (packageEntry.identifier !== packageJson.name) {
        throw new Error(`Malformed manifest ${serverJsonPath}: missing package entry for ${packageJson.name}`);
    }

    serverJson.version = packageJson.version;
    packageEntry.version = packageJson.version;

    return serverJson;
};

const synchronizeMcpRegistryVersions = (baseDirectory) => {
    // Only the standalone MCP Registry workspaces are synchronized; validation uses the same scope.
    const serverJsonFiles = glob.globSync(path.join(baseDirectory, "packages", "public", "@babylonjs", "*-mcp-server", "server.json").replace(/\\/g, "/"));

    for (const serverJsonPath of serverJsonFiles) {
        const packageJsonPath = path.join(path.dirname(serverJsonPath), "package.json");
        const packageJson = readJsonManifest(packageJsonPath);
        const serverJson = readJsonManifest(serverJsonPath);

        synchronizeMcpRegistryManifest(packageJson, serverJson, packageJsonPath, serverJsonPath);
        fs.writeFileSync(serverJsonPath, JSON.stringify(serverJson, null, 4));
        console.log(`Updated MCP registry versions in ${serverJsonPath} to ${packageJson.version}`);
    }
};

module.exports = {
    readJsonManifest,
    synchronizeMcpRegistryManifest,
    synchronizeMcpRegistryVersions,
};
