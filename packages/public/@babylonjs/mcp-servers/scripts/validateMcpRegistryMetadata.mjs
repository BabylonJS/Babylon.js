import Ajv from "ajv";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mcpServerCatalog } from "./mcpServerCatalog.mjs";

export const ExpectedMcpServerCount = mcpServerCatalog.length;
export const McpServerSchemaUrl = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
export const NpmRegistryUrl = "https://registry.npmjs.org";

const ScriptDirectory = dirname(fileURLToPath(import.meta.url));
const DefaultRepositoryRoot = resolve(ScriptDirectory, "../../../../..");
const SchemaPath = resolve(ScriptDirectory, "../schemas/2025-12-11/server.schema.json");
const ExpectedServersByDirectory = new Map(mcpServerCatalog.map((server) => [server.publicPackageName.replace("@babylonjs/", ""), server]));

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

const createSchemaValidator = async () => {
    const schema = await readJson(SchemaPath);
    const ajv = new Ajv({ allErrors: true, strict: false });
    ajv.addFormat("uri", (value) => {
        try {
            new URL(value);
            return true;
        } catch {
            return false;
        }
    });
    return ajv.compile(schema);
};

const formatSchemaErrors = (errors) => errors.map(({ instancePath, message }) => `${instancePath || "/"} ${message}`).join("; ");

const addEqualityError = (errors, label, actual, expected) => {
    if (actual !== expected) {
        errors.push(`${label} must be ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
    }
};

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const addUniqueValueErrors = (entries, errors, label, getValue) => {
    const owners = new Map();
    for (const entry of entries) {
        const value = getValue(entry);
        if (value === undefined) {
            continue;
        }
        const previousOwner = owners.get(value);
        if (previousOwner) {
            errors.push(`${label} ${JSON.stringify(value)} is shared by ${previousOwner} and ${entry.directoryName}`);
        } else {
            owners.set(value, entry.directoryName);
        }
    }
};

export const discoverStandaloneMcpPackages = async (repositoryRoot = DefaultRepositoryRoot) => {
    const publicPackagesDirectory = resolve(repositoryRoot, "packages/public/@babylonjs");
    const directoryEntries = await readdir(publicPackagesDirectory, { withFileTypes: true });
    const packageDirectories = directoryEntries
        .filter((entry) => entry.isDirectory() && entry.name.endsWith("-mcp-server"))
        .map((entry) => entry.name)
        .sort();

    return Promise.all(
        packageDirectories.map(async (directoryName) => {
            const packageDirectory = resolve(publicPackagesDirectory, directoryName);
            return {
                directoryName,
                packageJson: await readJson(resolve(packageDirectory, "package.json")),
                serverJson: await readJson(resolve(packageDirectory, "server.json")),
            };
        })
    );
};

export const validateMcpRegistryEntries = async (entries) => {
    const errors = [];
    const validateSchema = await createSchemaValidator();

    if (entries.length !== ExpectedMcpServerCount) {
        errors.push(`Expected ${ExpectedMcpServerCount} standalone MCP packages, discovered ${entries.length}`);
    }

    for (const { directoryName, packageJson, serverJson } of entries) {
        const expectedServer = ExpectedServersByDirectory.get(directoryName);
        if (!expectedServer) {
            errors.push(`Unexpected standalone MCP package directory ${directoryName}`);
            continue;
        }

        if (!validateSchema(serverJson)) {
            errors.push(`${directoryName}/server.json does not match ${McpServerSchemaUrl}: ${formatSchemaErrors(validateSchema.errors ?? [])}`);
        }
        if (!isRecord(packageJson)) {
            errors.push(`${directoryName}/package.json must contain a JSON object`);
            continue;
        }
        if (!isRecord(serverJson)) {
            errors.push(`${directoryName}/server.json must contain a JSON object`);
            continue;
        }

        const packageEntries = serverJson.packages;
        if (!Array.isArray(packageEntries) || packageEntries.length !== 1) {
            errors.push(`${directoryName}/server.json must contain exactly one package entry`);
            continue;
        }

        const packageEntry = packageEntries[0];
        if (!isRecord(packageEntry)) {
            errors.push(`${directoryName}/server.json package entry must be a JSON object`);
            continue;
        }
        addEqualityError(
            errors,
            `${directoryName} package.json bin`,
            JSON.stringify(packageJson.bin),
            JSON.stringify({ [expectedServer.standaloneBinName]: `dist/${expectedServer.outputName}` })
        );
        addEqualityError(errors, `${directoryName} server.json $schema`, serverJson.$schema, McpServerSchemaUrl);
        addEqualityError(errors, `${directoryName} package.json name`, packageJson.name, expectedServer.publicPackageName);
        addEqualityError(errors, `${directoryName} server.json name`, serverJson.name, expectedServer.registryName);
        addEqualityError(errors, `${directoryName} package.json mcpName`, packageJson.mcpName, serverJson.name);
        addEqualityError(errors, `${directoryName} server package identifier`, packageEntry.identifier, packageJson.name);
        addEqualityError(errors, `${directoryName} server version`, serverJson.version, packageJson.version);
        addEqualityError(errors, `${directoryName} server package version`, packageEntry.version, packageJson.version);
        addEqualityError(errors, `${directoryName} server package registryType`, packageEntry.registryType, "npm");
        addEqualityError(errors, `${directoryName} server package registryBaseUrl`, packageEntry.registryBaseUrl, NpmRegistryUrl);
        addEqualityError(errors, `${directoryName} server package transport`, packageEntry.transport?.type, "stdio");
    }

    addUniqueValueErrors(entries, errors, "package name", ({ packageJson }) => packageJson?.name);
    addUniqueValueErrors(entries, errors, "MCP server name", ({ serverJson }) => serverJson?.name);
    addUniqueValueErrors(entries, errors, "npm package identifier", ({ serverJson }) => serverJson?.packages?.[0]?.identifier);

    for (const expectedDirectory of ExpectedServersByDirectory.keys()) {
        if (!entries.some(({ directoryName }) => directoryName === expectedDirectory)) {
            errors.push(`Missing standalone MCP package directory ${expectedDirectory}`);
        }
    }

    if (errors.length > 0) {
        throw new Error(`MCP registry metadata validation failed:\n- ${errors.join("\n- ")}`);
    }
};

export const validateMcpRegistryMetadata = async (repositoryRoot = DefaultRepositoryRoot) => {
    const entries = await discoverStandaloneMcpPackages(repositoryRoot);
    await validateMcpRegistryEntries(entries);
    return entries;
};

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
    try {
        const entries = await validateMcpRegistryMetadata();
        console.log(`Validated ${entries.length} standalone MCP server packages.`);
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
