import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices";
import { EmitTypeScriptFiles, type ITsEmitOutput } from "./tsEmit";

interface IEmitRequest {
    id: number;
    files: Record<string, string>;
}

interface IEmitResponse {
    id: number;
    outputs?: Record<string, ITsEmitOutput>;
    error?: string;
}

self.onmessage = (event: MessageEvent<IEmitRequest>) => {
    if (event.origin !== "" && event.origin !== self.location.origin) {
        return;
    }
    const { id, files } = event.data;
    try {
        const outputs = EmitTypeScriptFiles(ts, files);
        self.postMessage({ id, outputs } satisfies IEmitResponse);
    } catch (error) {
        self.postMessage({
            id,
            error: error instanceof Error ? error.message : String(error),
        } satisfies IEmitResponse);
    }
};
