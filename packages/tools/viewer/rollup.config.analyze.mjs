import { createConfig } from "./rollup.config.common.mjs";
import terser from "@rollup/plugin-terser";
import { minifyTemplateLiterals } from "rollup-plugin-minify-template-literals";
import { relative, sep } from "path";

/**
 * Emits the module import graph (in the rollup-plugin-visualizer "raw-data" shape consumed by
 * scripts/queryRollupStats.js) so import chains can be inspected without an extra dependency.
 * @param fileName Output file name, relative to the output directory.
 * @returns A Rollup plugin.
 */
function importGraph(fileName) {
    return {
        name: "import-graph",
        generateBundle() {
            const ids = [...this.getModuleIds()];
            const uids = new Map(ids.map((id, index) => [id, String(index)]));
            const nodeMetas = {};
            for (const id of ids) {
                const info = this.getModuleInfo(id);
                const toRefs = (list, dynamic) => list.filter((dep) => uids.has(dep)).map((dep) => ({ uid: uids.get(dep), ...(dynamic ? { dynamic: true } : {}) }));
                nodeMetas[uids.get(id)] = {
                    id: id.startsWith(process.cwd() + sep) ? "/" + relative(process.cwd(), id).replace(/\\/g, "/") : id,
                    imported: [...toRefs(info.importedIds, false), ...toRefs(info.dynamicallyImportedIds, true)],
                    importedBy: [...toRefs(info.importers, false), ...toRefs(info.dynamicImporters, true)],
                };
            }
            this.emitFile({ type: "asset", fileName, source: JSON.stringify({ nodeMetas }) });
        },
    };
}

const analyzeConfig = createConfig("dist/analyze");
analyzeConfig.plugins = [...analyzeConfig.plugins, terser(), minifyTemplateLiterals(), importGraph("stats.json")];

export default analyzeConfig;
