/* eslint-disable no-console */
const path = require("path");
const fs = require("fs");
const glob = require("glob");
const generateChangelog = require("./generateChangelog");
const { runCommand, getCurrentVersion } = require("./versionUtils");
const { synchronizeMcpRegistryVersions } = require("./updateMcpRegistryVersions");

const branchName = process.argv[2];

const config = require(path.resolve("./.build/config.json"));

const baseDirectory = path.resolve(".");

const updateEngineVersion = async (version) => {
    // get thinEngine.ts
    const abstractEngineFile = path.join(baseDirectory, "packages", "dev", "core", "src", "Engines", "abstractEngine.pure.ts");
    const abstractEngineData = fs.readFileSync(abstractEngineFile, "utf-8");
    const array = /"babylonjs@(.*)"/.exec(abstractEngineData);
    if (!array) {
        throw new Error("Could not find babylonjs version in abstractEngine.pure.ts");
    }

    const regexp = new RegExp(array[1] + '"', "g");
    const newAbstractEngineData = abstractEngineData.replace(regexp, version + '"');
    fs.writeFileSync(abstractEngineFile, newAbstractEngineData);
};

const updateCdnVersion = (version) => {
    // Update Tools._CdnVersion in core so CDN URLs are versioned at runtime
    const toolsFile = path.join(baseDirectory, "packages", "dev", "core", "src", "Misc", "tools.pure.ts");
    const toolsData = fs.readFileSync(toolsFile, "utf-8");
    const newToolsData = toolsData.replace(/static _CdnVersion = "(.*)"/, `static _CdnVersion = "${version}"`);
    if (newToolsData === toolsData) {
        throw new Error("Could not find Tools._CdnVersion to update");
    }
    fs.writeFileSync(toolsFile, newToolsData);
    console.log(`Updated Tools._CdnVersion to "${version}"`);

    // Update Transcoder.CdnVersion in ktx2Decoder so CDN URLs are versioned at runtime
    const transcoderFile = path.join(baseDirectory, "packages", "tools", "ktx2Decoder", "src", "transcoder.ts");
    const transcoderData = fs.readFileSync(transcoderFile, "utf-8");
    const newTranscoderData = transcoderData.replace(/static CdnVersion = "(.*)"/, `static CdnVersion = "${version}"`);
    if (newTranscoderData === transcoderData) {
        throw new Error("Could not find Transcoder.CdnVersion to update");
    }
    fs.writeFileSync(transcoderFile, newTranscoderData);
    console.log(`Updated Transcoder.CdnVersion to "${version}"`);
};

const updateSinceTag = async (version) => {
    // get all typescript files in the dev folder
    const files = glob.globSync(path.join(baseDirectory, "packages", "dev", "**", "*.ts").replace(/\\/g, "/"));
    files.forEach((file) => {
        try {
            // check if file contains @since\n
            const data = fs.readFileSync(file, "utf-8").replace(/\r/gm, "");
            if (data.indexOf("* @since\n") !== -1) {
                console.log(`Updating @since tag in ${file} to ${version}`);
                // replace @since with @since version
                const newData = data.replace(
                    /\* @since\n/gm,
                    `* @since ${version}
`
                );

                // write file
                fs.writeFileSync(file, newData);
            }
        } catch (e) {
            throw new Error(`Could not update @since tags in ${file}`, { cause: e });
        }
    });
    // run formatter to make sure the package.json files are formatted
    await runCommand("npx prettier --write packages/public/**/package.json");
};

// Babylon-scoped packages that are versioned independently from the monorepo and must NOT be bumped
// to the monorepo version. These are published from separate repositories on their own release cadence.
const externalBabylonPackages = new Set(["@babylonjs/lite"]);

// Update the babylon dependencies array (dep, dev, peer...) in place to the new version
const updateDependencies = (version, dependencies) => {
    let changed = false;
    if (dependencies) {
        Object.keys(dependencies).forEach((dependency) => {
            if (externalBabylonPackages.has(dependency)) {
                return;
            }
            if (dependency.startsWith("babylonjs") || dependency.startsWith("@babylonjs")) {
                // Cheap targetted way for now to update when needed
                const currentVersion = dependencies[dependency];

                // Target version is the requested one by default
                let newVersion = version;

                // If the new version is containing a modifier (~, ^...), We need to keep it.
                // If not, we reuse the current modifier if any.
                if (!isNaN(parseInt(version[0], 10))) {
                    if (currentVersion.startsWith("^")) {
                        newVersion = "^" + newVersion;
                    } else if (currentVersion.startsWith("~")) {
                        newVersion = "~" + newVersion;
                    }
                }

                // If the dependency contains the version already do not change anything
                // Else if the dependency contains several versions but this one, adds the new one in
                if (currentVersion.indexOf(newVersion) !== -1) {
                    newVersion = currentVersion;
                } else if (currentVersion.indexOf(" || ") > -1) {
                    newVersion = currentVersion + " || " + newVersion;
                }

                dependencies[dependency] = newVersion;
                changed = true;
            }
        });
    }
    return changed;
};

const updatePeerDependencies = (version) => {
    // get all package.json files in the public folder
    const files = glob.globSync(path.join(baseDirectory, "packages", "public", "**", "package.json").replace(/\\/g, "/"));
    files.forEach((file) => {
        try {
            // check if file contains @since\n
            const data = fs.readFileSync(file, "utf-8").replace(/\r/gm, "");
            const packageJson = JSON.parse(data);
            // check each peer dependency, if it is babylon, update it with the new version
            const changed = updateDependencies(version, packageJson.peerDependencies);
            if (changed) {
                console.log(`Updating Babylon peerDependencies in ${file} to ${version}`);
                // write file
                fs.writeFileSync(file, JSON.stringify(packageJson, null, 4));
            }
        } catch (e) {
            throw new Error(`Could not update peer dependencies in ${file}`, { cause: e });
        }
    });
};

const updatePackages = (version) => {
    // get all package.json files in the public folder
    const files = glob.globSync(path.join(baseDirectory, "packages", "public", "**", "package.json").replace(/\\/g, "/"));
    files.forEach((file) => {
        if (file.indexOf("node_modules") !== -1) {
            return;
        }
        try {
            // get the package.json as js objects
            const data = fs.readFileSync(file, "utf-8").replace(/\r/gm, "");
            const packageJson = JSON.parse(data);

            const name = packageJson.name;
            if (name === undefined) {
                return;
            }
            if (name.startsWith("babylonjs") || name.startsWith("@babylonjs") || name.startsWith("create-babylonjs")) {
                // if not private bump the revision.
                packageJson.version = version;
                console.log(`Updating Babylon package json version in ${file} to ${version}`);
            }

            // And lets update the devDependencies/dependencies
            updateDependencies(version, packageJson.devDependencies);
            updateDependencies(version, packageJson.dependencies);

            // write file
            fs.writeFileSync(file, JSON.stringify(packageJson, null, 4));
        } catch (e) {
            throw new Error(`Could not update package metadata in ${file}`, { cause: e });
        }
    });
};

async function main() {
    // Gets the current version to update
    const previousVersion = getCurrentVersion();
    let [major, minor, revision] = previousVersion.split(".");

    // Update accordingly
    if (config.versionDefinition === "major") {
        major++;
        minor = 0;
        revision = 0;
    } else if (config.versionDefinition === "minor") {
        minor++;
        revision = 0;
    } else {
        revision++;
    }

    // Gets the new version
    const version = [major, minor, revision].join(".");

    // update package.json
    updatePackages(version);
    // update MCP registry manifests from their adjacent, newly versioned package.json files
    synchronizeMcpRegistryVersions(baseDirectory);
    // update engine version
    await updateEngineVersion(version);
    // update CDN version in Tools and ktx2Decoder
    updateCdnVersion(version);
    // generate changelog
    const latestVersionMarkdown = await generateChangelog(version);
    // write release notes for the GitHub Release task
    if (latestVersionMarkdown) {
        fs.writeFileSync(path.resolve(__dirname, "../.build/release-notes.md"), latestVersionMarkdown);
        console.log("Release notes written to .build/release-notes.md");
    }
    // update since tags
    await updateSinceTag(version);
    // if major, update peer dependencies
    if (config.versionDefinition === "major") {
        updatePeerDependencies(`^${version}`);
    }
}
if (!branchName) {
    console.log("Please provide a branch name");
    process.exit(1);
} else {
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
