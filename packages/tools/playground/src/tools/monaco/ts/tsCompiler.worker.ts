import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices";
import { EmitTypeScriptFiles, type ITsEmitOutput } from "./tsEmit";

interface IEmitRequest {
    id: number;
    files: Record<string, string>;
}

interface IEmitResponse {
    type?: "ready" | "result";
    id?: number;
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
        self.postMessage({ type: "result", id, outputs } satisfies IEmitResponse);
    } catch (error) {
        self.postMessage({
            type: "result",
            id,
            error: error instanceof Error ? error.message : String(error),
        } satisfies IEmitResponse);
    }
};

// Signal successful module evaluation so the client can distinguish async
// bootstrap failures (e.g. missing/blocked worker bundle) from runtime crashes.
self.postMessage({ type: "ready" } satisfies IEmitResponse);
