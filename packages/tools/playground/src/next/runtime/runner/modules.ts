import { init, parse } from "es-module-lexer";

import { type IExecutionSnapshot } from "../../contracts/runner";

const ModuleRoot = "https://playground-local.invalid/";
const LocalPrefix = "@playground-local/";

/** One native ESM graph. Local imports use synthetic names so blob modules can reference each other, even in cycles. */
export class RunnerModules {
    private readonly _urls: string[] = [];
    private _importMap?: HTMLScriptElement;

    /**
     * Imports one resolved execution snapshot inside the runner.
     * @param snapshot Compiled code and pinned imports.
     * @param signal Stops graph preparation if the frame is retiring.
     * @returns Namespace of the entry module.
     */
    public async loadAsync(snapshot: IExecutionSnapshot, signal: AbortSignal): Promise<Record<string, unknown>> {
        await init;
        signal.throwIfAborted();

        const imports = new Map(Object.entries(snapshot.importMap));
        if (Array.from(imports.keys()).some((specifier) => specifier.startsWith(LocalPrefix))) {
            throw new Error(`"${LocalPrefix}" is reserved for local Playground modules.`);
        }

        const names = new Map(Object.keys(snapshot.modules).map((path, index) => [new URL(path, ModuleRoot).href, `${LocalPrefix}${index}`]));
        const entry = names.get(new URL(snapshot.entry, ModuleRoot).href);
        if (!entry || names.size !== Object.keys(snapshot.modules).length) {
            throw new Error("The Playground snapshot has a missing entry or duplicate module paths.");
        }

        for (const [path, source] of Object.entries(snapshot.modules)) {
            const moduleUrl = new URL(path, ModuleRoot).href;
            const [specifiers] = parse(source, path);
            let code = source;
            for (const { n, d, s, e } of specifiers.slice().reverse()) {
                if (!n || !(n.startsWith("./") || n.startsWith("../") || n.startsWith("/"))) {
                    continue;
                }
                const target = names.get(new URL(n, moduleUrl).href);
                if (!target) {
                    throw new Error(`Module "${path}" imports "${n}", which is not in the execution snapshot.`);
                }
                code = code.slice(0, s) + (d === -1 ? target : JSON.stringify(target)) + code.slice(e);
            }
            const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
            this._urls.push(url);
            imports.set(names.get(moduleUrl)!, url);
        }

        const map = document.createElement("script");
        map.type = "importmap";
        map.textContent = JSON.stringify({ imports: Object.fromEntries(imports) });
        document.head.appendChild(map);
        this._importMap = map;
        // The resolver supplies the URL for external packages; the browser resolves those through the map above.
        return await import(/* @vite-ignore */ imports.get(entry)!);
    }

    /** Releases all URLs, including any created before a load failed. */
    public dispose(): void {
        this._importMap?.remove();
        for (const url of this._urls) {
            URL.revokeObjectURL(url);
        }
        this._urls.length = 0;
    }
}
