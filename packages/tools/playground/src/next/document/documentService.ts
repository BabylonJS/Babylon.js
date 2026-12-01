import { FetchSnippet, ParseBabylonLiteSnippetResponse, ParsePlaygroundSourceResponse, ParsePlaygroundDocumentResponse, type ISnippetServerResponse } from "@tools/snippet-loader";
import { type IDisposable } from "core/index";
import { Logger } from "core/Misc/logger";
import { Observable } from "core/Misc/observable";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IToastService, ToastServiceIdentity } from "shared-ui-components/modularTool/services/toastService";

import {
    type BackendPreference,
    type DeepReadonly,
    type DocumentOrigin,
    type IDocumentMetadata,
    type IPlaygroundDocument,
    DocumentFormatVersion,
    ExecutionContractVersion,
} from "../contracts/document";
import { type IDocumentService, type ISaveResult, DocumentServiceIdentity } from "../contracts/services";
import { ReadDraft, WriteDraft, GetDraftKey, type DraftStorage } from "./drafts";
import { CreateDefaultDocument } from "./templates";

interface IDocumentServiceOptions {
    getStorage?: () => DraftStorage;
    reportError?: (error: unknown) => void;
    fetchSnippet?: (id: string) => Promise<ISnippetServerResponse>;
    // No writer is installed in production until V3 readers have shipped.
    writeV3?: (document: DeepReadonly<IPlaygroundDocument>, metadata: Readonly<IDocumentMetadata>, id?: string) => Promise<ISaveResult>;
}

function NewMetadata(): IDocumentMetadata {
    return { name: "", description: "", tags: "" };
}

function LegacyBackend(engine: string | undefined): BackendPreference {
    switch (engine) {
        case "WebGL":
        case "WebGL1":
            return "webgl1";
        case "WebGL2":
            return "webgl2";
        case "WebGPU":
            return "webgpu";
        default:
            return "auto";
    }
}

function ReadSnippet(response: ISnippetServerResponse, id: string, revision: string) {
    const modern = ParsePlaygroundDocumentResponse(response);
    if (modern) {
        return { document: modern, metadata: { name: response.name ?? "", description: response.description ?? "", tags: response.tags ?? "" }, legacyFormat: false };
    }

    if (ParseBabylonLiteSnippetResponse(response)) {
        throw new Error(`Open this snippet in the Babylon Lite Playground: https://liteplayground.babylonjs.com/snippet/${id}/v/${revision}`);
    }

    const classic = ParsePlaygroundSourceResponse(response, `${id}#${revision}`);
    if (!classic) {
        throw new Error("This is not a Babylon.js Playground snippet.");
    }

    const { language, manifest, files, engineType, metadata } = classic;
    const entry = manifest?.entry ?? (language === "TS" ? "index.ts" : "index.js");
    const imports = manifest?.imports ?? {};
    if (
        (language !== "JS" && language !== "TS") ||
        typeof entry !== "string" ||
        !Object.prototype.hasOwnProperty.call(files, entry) ||
        Object.values(files).some((value) => typeof value !== "string") ||
        typeof imports !== "object" ||
        Array.isArray(imports) ||
        Object.values(imports).some((value) => typeof value !== "string")
    ) {
        throw new Error("Invalid classic Playground source.");
    }

    const document: IPlaygroundDocument = {
        formatVersion: DocumentFormatVersion,
        executionContract: ExecutionContractVersion,
        runtime: "classic",
        language,
        entry,
        files,
        backend: LegacyBackend(engineType),
        framework: { channel: "preview" },
        imports,
    };
    return { document, metadata, legacyFormat: true };
}

/**
 * Creates a preview document service.
 * @param options - Storage and transport dependencies; sharing is disabled without an explicit writer.
 * @returns A disposable document service.
 */
export function CreateDocumentService(options: IDocumentServiceOptions = {}): IDocumentService & IDisposable {
    const { getStorage, fetchSnippet = FetchSnippet, writeV3, reportError = (error) => Logger.Warn(String(error)) } = options;
    const onChanged = new Observable<void>();
    let document = CreateDefaultDocument("babylon-esm");
    let metadata = NewMetadata();
    let origin: DocumentOrigin = { kind: "new" };
    let dirty = false;
    let generation = 0;
    let editVersion = 0;
    let loadRequest = 0;
    let saving = false;

    const withStorage = <T>(action: (storage: DraftStorage) => T): T | undefined => {
        try {
            return getStorage ? action(getStorage()) : undefined;
        } catch (error) {
            reportError(new Error("Could not access the Playground preview draft.", { cause: error }));
        }
        return undefined;
    };

    const currentDraftKey = () => GetDraftKey(origin);
    const restoreDraft = (key: string) => {
        const draft = withStorage((storage) => ReadDraft(storage, key));
        if (draft) {
            ({ document, metadata } = draft);
            dirty = true;
        }
    };

    restoreDraft(GetDraftKey(origin));
    if (dirty) {
        origin = { kind: "local", draftKey: GetDraftKey(origin) };
    }

    const markEdited = () => {
        editVersion++;
        dirty = true;
        withStorage((storage) => WriteDraft(storage, currentDraftKey(), document, metadata));
        onChanged.notifyObservers();
    };

    const persistAsync = async (fork: boolean): Promise<ISaveResult> => {
        if (!writeV3) {
            throw new Error("Sharing from the Playground preview is not enabled. Edits are kept as a local draft.");
        }
        if (saving) {
            throw new Error("A Playground save is already in progress.");
        }

        const snippet = origin.kind === "snippet" ? origin : undefined;
        if (!fork && snippet?.legacyFormat) {
            throw new Error("Fork this classic Playground snippet to save it in the new format.");
        }
        const savedGeneration = generation;
        const savedEditVersion = editVersion;
        const savedKey = currentDraftKey();
        saving = true;
        try {
            const result = await writeV3(document, metadata, fork ? undefined : snippet?.id);
            if (generation === savedGeneration) {
                origin = { kind: "snippet", id: result.id, revision: result.revision, legacyFormat: false };
                dirty = editVersion !== savedEditVersion;
                withStorage((storage) => {
                    if (dirty) {
                        WriteDraft(storage, currentDraftKey(), document, metadata);
                    }
                    if (!dirty || savedKey !== currentDraftKey()) {
                        storage.removeItem(savedKey);
                    }
                });
                onChanged.notifyObservers();
            }
            return result;
        } finally {
            saving = false;
        }
    };

    return {
        get document() {
            return document;
        },
        get metadata() {
            return metadata;
        },
        get origin() {
            return origin;
        },
        get isDirty() {
            return dirty;
        },
        onChanged,
        newDocument(runtime) {
            generation++;
            loadRequest++;
            document = CreateDefaultDocument(runtime);
            metadata = NewMetadata();
            origin = { kind: "new" };
            dirty = false;
            withStorage((storage) => storage.removeItem(currentDraftKey()));
            onChanged.notifyObservers();
        },
        async loadSnippetAsync(reference) {
            const request = ++loadRequest;
            const match = /^#?([A-Za-z0-9]+)(?:#(\d+))?$/.exec(reference.trim());
            if (!match) {
                throw new Error("Invalid Playground snippet ID. Use ID or ID#revision.");
            }
            const [, id, revision = "0"] = match;
            const requestedEditVersion = editVersion;
            const obsolete = () => request !== loadRequest || requestedEditVersion !== editVersion;
            let response: ISnippetServerResponse;
            try {
                response = await fetchSnippet(`${id}#${revision}`);
            } catch (error) {
                if (!obsolete()) {
                    throw error;
                }
                return;
            }
            if (obsolete()) {
                return;
            }
            const snippet = ReadSnippet(response, id, revision);
            generation++;
            ({ document, metadata } = snippet);
            origin = { kind: "snippet", id, revision, legacyFormat: snippet.legacyFormat };
            dirty = false;
            restoreDraft(currentDraftKey());
            onChanged.notifyObservers();
        },
        setFileContent(path, content) {
            if (Object.prototype.hasOwnProperty.call(document.files, path) && document.files[path] === content) {
                return;
            }
            document = { ...document, files: { ...document.files, [path]: content } };
            markEdited();
        },
        setMetadata(partial) {
            const next = { ...metadata, ...partial };
            if (next.name === metadata.name && next.description === metadata.description && next.tags === metadata.tags) {
                return;
            }
            metadata = next;
            markEdited();
        },
        saveAsync: async () => await persistAsync(false),
        forkAsync: async () => await persistAsync(true),
        dispose() {
            generation++;
            loadRequest++;
            onChanged.clear();
        },
    };
}

/** Wires document storage and snippet links to the opt-in preview only. */
export const DocumentServiceDefinition: ServiceDefinition<[IDocumentService], [IToastService]> = {
    friendlyName: "Playground Document Service",
    produces: [DocumentServiceIdentity],
    consumes: [ToastServiceIdentity],
    factory: (toastService) => {
        const reportError = (error: unknown) => toastService.showToast(error instanceof Error ? error.message : String(error), { intent: "error" });
        const documentService = CreateDocumentService({ getStorage: () => window.localStorage, reportError });
        const loadHashAsync = async () => {
            if (window.location.hash) {
                try {
                    await documentService.loadSnippetAsync(window.location.hash);
                } catch (error) {
                    reportError(error);
                }
            }
        };
        const loadHash = () => void loadHashAsync();
        window.addEventListener("hashchange", loadHash);
        loadHash();
        const { dispose } = documentService;
        documentService.dispose = () => {
            window.removeEventListener("hashchange", loadHash);
            dispose();
        };
        return documentService;
    },
};
