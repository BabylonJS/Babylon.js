import {
    BuildPlaygroundDocumentEnvelope,
    DEFAULT_SNIPPET_URL,
    ParseBabylonLiteSnippetResponse,
    ParsePlaygroundSourceResponse,
    ParsePlaygroundDocumentResponse,
    type ISnippetServerResponse,
} from "@tools/snippet-loader";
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
import { type IDocumentService, type ISaveResult, type ResolveSaveSnapshot, DocumentServiceIdentity } from "../contracts/services";
import { IsReplayablePackagePin } from "../resolve/resolutionPolicy";
import { ReadDraft, WriteDraft, GetDraftKey, type DraftStorage } from "./drafts";
import { CreateDefaultDocument } from "./templates";

interface IDocumentServiceOptions {
    getStorage?: () => DraftStorage;
    ownerWindow?: Window;
    reportError?: (error: unknown) => void;
    fetchSnippet?: (id: string, signal: AbortSignal) => Promise<ISnippetServerResponse>;
    writeV3?: (document: DeepReadonly<IPlaygroundDocument>, metadata: Readonly<IDocumentMetadata>, id?: string) => Promise<ISaveResult>;
}

async function ReadDocumentAsync(reference: string, signal: AbortSignal): Promise<ISnippetServerResponse> {
    const response = await fetch(`${DEFAULT_SNIPPET_URL}/${reference.replace("#", "/")}`, { signal });
    if (!response.ok) {
        throw new Error(`Failed to fetch snippet "${reference}": ${response.status} ${response.statusText}`);
    }
    return (await response.json()) as ISnippetServerResponse;
}

async function WriteDocumentAsync(document: DeepReadonly<IPlaygroundDocument>, metadata: Readonly<IDocumentMetadata>, id?: string): Promise<ISaveResult> {
    const url = id ? `${DEFAULT_SNIPPET_URL}/${encodeURIComponent(id)}` : DEFAULT_SNIPPET_URL;
    const body = JSON.stringify(BuildPlaygroundDocumentEnvelope(document, metadata));
    const signal = AbortSignal.timeout(15000);
    let result: unknown;
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: new Headers([["Content-Type", "application/json"]]),
            body,
            signal,
        });
        if (!response.ok) {
            throw new Error(`The snippet server rejected the save (HTTP ${response.status}).`);
        }
        result = await response.json();
        signal.throwIfAborted();
    } catch (error) {
        if (signal.aborted) {
            throw new Error("The save timed out. The remote outcome is unknown; your edits have been kept.", { cause: error });
        }
        throw error;
    }

    if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string" || !/^[A-Za-z0-9]+$/.test(result.id)) {
        throw new Error("The snippet server did not return a valid snippet ID.");
    }
    const version = "version" in result ? result.version : undefined;
    const revision = version == null && !id ? "0" : typeof version === "string" || typeof version === "number" ? String(version) : "";
    if (!/^\d+$/.test(revision) || (id && (result.id !== id || Number(revision) === 0))) {
        throw new Error("The snippet server did not return a valid revision.");
    }
    return { id: result.id, revision };
}

function NormalizeLegacyPath(path: string): string {
    return path
        .split("/")
        .filter((segment) => segment !== ".")
        .join("/");
}

function NormalizeLegacyFiles(files: IPlaygroundDocument["files"]): { files: IPlaygroundDocument["files"] } | { collision: string } {
    const normalized = new Map<string, [string, string]>();
    let changed = false;
    for (const [path, content] of Object.entries(files)) {
        const target = NormalizeLegacyPath(path);
        const previous = normalized.get(target);
        if (previous) {
            return { collision: `Cannot convert legacy file paths '${previous[0]}' and '${path}': both become '${target}'.` };
        }
        changed ||= target !== path;
        normalized.set(target, [path, content]);
    }
    return { files: changed ? Object.fromEntries([...normalized].map(([target, [, content]]) => [target, content])) : files };
}

function WithNormalizedPaths(document: IPlaygroundDocument, files: IPlaygroundDocument["files"]): IPlaygroundDocument {
    return files === document.files ? document : { ...document, entry: NormalizeLegacyPath(document.entry), files };
}

function NewMetadata(): IDocumentMetadata {
    return { name: "", description: "", tags: "" };
}

function ValidateFilePath(path: string): string {
    const normalized = path.trim().replaceAll("\\", "/");
    if (
        !normalized ||
        normalized.includes(":") ||
        normalized.startsWith("/") ||
        normalized.endsWith("/") ||
        normalized.split("/").some((segment) => !segment || segment === "." || segment === "..")
    ) {
        throw new Error("Use a non-empty project-relative file path.");
    }
    return normalized;
}

function IsExecutableFile(path: string): boolean {
    const lower = path.toLowerCase();
    return !/\.d\.[cm]?ts$/.test(lower) && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(lower);
}

function SelectEntry(files: Readonly<Record<string, string>>, preferred?: string): string {
    if (preferred && Object.prototype.hasOwnProperty.call(files, preferred) && IsExecutableFile(preferred)) {
        return preferred;
    }
    const entry = Object.keys(files).find(IsExecutableFile);
    if (!entry) {
        throw new Error("A Playground document must contain at least one executable JavaScript or TypeScript file.");
    }
    return entry;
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
 * @param options - Storage and transport dependencies; remote saves require an explicit writer.
 * @returns A disposable document service.
 */
export function CreateDocumentService(options: IDocumentServiceOptions = {}): IDocumentService & IDisposable & { flushDraft(): boolean } {
    const { getStorage, ownerWindow, fetchSnippet = ReadDocumentAsync, writeV3, reportError = (error) => Logger.Warn(String(error)) } = options;
    const onChanged = new Observable<void>();
    let document = CreateDefaultDocument("classic");
    let metadata = NewMetadata();
    let origin: DocumentOrigin = { kind: "new" };
    let baselineFiles: IPlaygroundDocument["files"] | undefined = document.files;
    let baselineEntry: string | undefined = document.entry;
    let baselineMetadata = metadata;
    const changedFiles = new Set<string>();
    let draftTimer: ReturnType<typeof setTimeout> | undefined;
    let persistedEditVersion: number | undefined;
    let knownDraftValue: string | undefined;
    let generation = 0;
    let editVersion = 0;
    let loadRequest = 0;
    let saving = false;
    let disposed = false;

    const withStorage = <T>(action: (storage: DraftStorage) => T): T | undefined => {
        try {
            return getStorage ? action(getStorage()) : undefined;
        } catch (error) {
            reportError(new Error("Could not access the Playground preview draft.", { cause: error }));
        }
        return undefined;
    };

    const currentDraftKey = () => GetDraftKey(origin);
    const removeKnownDraft = (key: string, value: string | undefined): boolean => {
        if (value === undefined) {
            return true;
        }
        return (
            withStorage((storage) => {
                if (storage.getItem(key) === value) {
                    storage.removeItem(key);
                }
                return true;
            }) === true
        );
    };
    const sameMetadata = (left: IDocumentMetadata, right: IDocumentMetadata) => left.name === right.name && left.description === right.description && left.tags === right.tags;
    const isDirty = () => !baselineFiles || changedFiles.size !== 0 || document.entry !== baselineEntry || !sameMetadata(metadata, baselineMetadata);
    const trackFile = (path: string) => {
        if (
            baselineFiles &&
            Object.prototype.hasOwnProperty.call(baselineFiles, path) === Object.prototype.hasOwnProperty.call(document.files, path) &&
            baselineFiles[path] === document.files[path]
        ) {
            changedFiles.delete(path);
        } else {
            changedFiles.add(path);
        }
    };
    const setBaseline = (files: IPlaygroundDocument["files"] | undefined, entry: string | undefined, savedMetadata: IDocumentMetadata) => {
        baselineFiles = files;
        baselineEntry = entry;
        baselineMetadata = savedMetadata;
        changedFiles.clear();
        if (files !== document.files) {
            for (const path of new Set([...Object.keys(files ?? {}), ...Object.keys(document.files)])) {
                trackFile(path);
            }
        }
    };
    const cancelDraftWrite = () => {
        clearTimeout(draftTimer);
        draftTimer = undefined;
    };
    const flushDraft = () => {
        cancelDraftWrite();
        const key = currentDraftKey();
        if (!isDirty()) {
            if (removeKnownDraft(key, knownDraftValue)) {
                knownDraftValue = undefined;
                persistedEditVersion = editVersion;
            }
            return false;
        }
        if (persistedEditVersion === editVersion) {
            return knownDraftValue !== undefined && withStorage((storage) => storage.getItem(key)) === knownDraftValue;
        }
        const value = withStorage((storage) => WriteDraft(storage, key, document, metadata, origin.kind === "snippet" && origin.legacyFormat));
        if (value === undefined) {
            return false;
        }
        knownDraftValue = value;
        persistedEditVersion = editVersion;
        return true;
    };
    const readDraft = (key: string) => withStorage((storage) => ReadDraft(storage, key));
    const restoreNewDraft = () => {
        const key = currentDraftKey();
        const draft = readDraft(key);
        knownDraftValue = draft?.value;
        if (draft) {
            ({ document, metadata } = draft);
            origin = { kind: "local", draftKey: key };
            const defaultDocument = CreateDefaultDocument(document.runtime);
            setBaseline(defaultDocument.files, defaultDocument.entry, NewMetadata());
        }
        if (draft && !isDirty()) {
            persistedEditVersion = undefined;
            flushDraft();
        } else {
            persistedEditVersion = editVersion;
        }
    };
    restoreNewDraft();
    ownerWindow?.addEventListener("pagehide", flushDraft);

    const markEdited = () => {
        editVersion++;
        cancelDraftWrite();
        draftTimer = setTimeout(flushDraft, 250);
        onChanged.notifyObservers();
    };

    const persistAsync = async (fork: boolean, resolveSnapshot?: ResolveSaveSnapshot): Promise<ISaveResult> => {
        if (!writeV3) {
            throw new Error("Saving from the Playground preview is not enabled. Edits are kept as a local draft.");
        }
        if (saving) {
            throw new Error("A Playground save is already in progress.");
        }

        const snippet = origin.kind === "snippet" ? origin : undefined;
        if (!fork && snippet?.legacyFormat) {
            throw new Error("Fork this classic Playground snippet to save it in the new format.");
        }
        const savedGeneration = generation;
        const savedKey = currentDraftKey();
        saving = true;
        try {
            if (snippet?.legacyFormat) {
                const normalized = NormalizeLegacyFiles(document.files);
                if ("collision" in normalized) {
                    throw new Error(normalized.collision);
                }
                if (normalized.files !== document.files) {
                    const baseline = baselineFiles && NormalizeLegacyFiles(baselineFiles);
                    document = WithNormalizedPaths(document, normalized.files);
                    setBaseline(
                        baseline && "files" in baseline ? baseline.files : baselineFiles,
                        baselineEntry === undefined ? undefined : NormalizeLegacyPath(baselineEntry),
                        baselineMetadata
                    );
                    persistedEditVersion = undefined;
                    flushDraft();
                    onChanged.notifyObservers();
                }
            }
            const savedDocument = document;
            const savedMetadata = metadata;
            let resolution = savedDocument.resolution;
            if (resolveSnapshot) {
                try {
                    resolution = await resolveSnapshot(savedDocument, AbortSignal.timeout(10000));
                } catch (error) {
                    if (snippet?.legacyFormat) {
                        throw new Error("This legacy snippet cannot run in Next and was not converted. Use the Classic link to open the original saved revision.", {
                            cause: error,
                        });
                    }
                    resolution =
                        savedDocument.runtime !== "classic" && resolution
                            ? {
                                  ...resolution,
                                  incomplete: true,
                                  dependencies: Object.fromEntries(
                                      Object.entries(resolution.dependencies).filter(([specifier, dependency]) => IsReplayablePackagePin(specifier, dependency))
                                  ),
                              }
                            : undefined;
                }
            }
            const published = resolution === savedDocument.resolution ? savedDocument : { ...savedDocument, resolution };
            const result = await writeV3(published, savedMetadata, fork ? undefined : snippet?.id);
            if (!disposed && generation === savedGeneration) {
                const savedDraftValue = knownDraftValue;
                // eslint-disable-next-line require-atomic-updates -- The generation guard excludes document replacements.
                origin = { kind: "snippet", id: result.id, revision: result.revision, legacyFormat: false };
                if (document.resolution !== resolution) {
                    // eslint-disable-next-line require-atomic-updates -- Keep source edits made while resolving or saving.
                    document = { ...document, resolution };
                }
                const draftKeyChanged = savedKey !== currentDraftKey();
                if (draftKeyChanged) {
                    knownDraftValue = undefined;
                }
                setBaseline(savedDocument.files, savedDocument.entry, savedMetadata);
                persistedEditVersion = undefined;
                const keptEdits = flushDraft();
                if ((!isDirty() || keptEdits) && draftKeyChanged) {
                    removeKnownDraft(savedKey, savedDraftValue);
                }
                onChanged.notifyObservers();
            }
            return result;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- The save guard prevents another call from owning this flag.
            saving = false;
        }
    };

    return {
        get document() {
            return document;
        },
        get documentGeneration() {
            return generation;
        },
        get metadata() {
            return metadata;
        },
        get origin() {
            return origin;
        },
        get isDirty() {
            return isDirty();
        },
        onChanged,
        flushDraft,
        newDocument(runtime, options) {
            const keepSnippetDraft = options?.keepSnippetDraft && origin.kind === "snippet";
            if (isDirty() && !options?.discardUnsavedChanges && !(keepSnippetDraft && flushDraft())) {
                throw new Error("Confirm before discarding the current edits.");
            }
            cancelDraftWrite();
            generation++;
            loadRequest++;
            const wasSnippet = origin.kind === "snippet";
            if (!keepSnippetDraft) {
                removeKnownDraft(currentDraftKey(), knownDraftValue);
            }
            knownDraftValue = undefined;
            document = CreateDefaultDocument(runtime);
            metadata = NewMetadata();
            origin = { kind: "new" };
            setBaseline(document.files, document.entry, metadata);
            persistedEditVersion = undefined;
            if (wasSnippet) {
                restoreNewDraft();
            } else {
                persistedEditVersion = editVersion;
            }
            onChanged.notifyObservers();
        },
        async loadSnippetAsync(reference, options) {
            const cancellation = options?.signal;
            cancellation?.throwIfAborted();
            const request = ++loadRequest;
            const match = /^#?([A-Za-z0-9]+)(?:#(\d+))?$/.exec(reference.trim());
            if (!match) {
                throw new Error("Invalid Playground snippet ID. Use ID or ID#revision.");
            }
            const [, id, revision = "0"] = match;
            const keptEdits = flushDraft();
            const wouldDiscardEdits = isDirty() && !keptEdits;
            if (wouldDiscardEdits && !options?.discardUnsavedChanges) {
                throw new Error("The current edits could not be kept in this browser. Confirm before discarding them.");
            }
            const discardedKey = wouldDiscardEdits ? currentDraftKey() : undefined;
            const discardedValue = knownDraftValue;
            const requestedEditVersion = editVersion;
            const obsolete = () => request !== loadRequest || requestedEditVersion !== editVersion;
            const targetKey = GetDraftKey({ kind: "snippet", id, revision, legacyFormat: false });
            const requestAbort = new AbortController();
            const timeout = new Error("Opening the snippet timed out.");
            const timer = setTimeout(() => requestAbort.abort(timeout), 10000);
            const cancel = () => requestAbort.abort(cancellation?.reason);
            cancellation?.addEventListener("abort", cancel, { once: true });
            const { signal } = requestAbort;
            let response: ISnippetServerResponse | undefined;
            let fetchError: unknown;
            try {
                const fetched = await fetchSnippet(`${id}#${revision}`, signal);
                signal.throwIfAborted();
                response = fetched;
            } catch (error) {
                fetchError = signal.aborted ? signal.reason : error;
            } finally {
                clearTimeout(timer);
                cancellation?.removeEventListener("abort", cancel);
            }
            if (cancellation?.aborted || obsolete()) {
                return;
            }
            const snippet = response && ReadSnippet(response, id, revision);
            const storedDraft = readDraft(targetKey);
            const draft = targetKey === discardedKey && storedDraft?.value === discardedValue ? undefined : storedDraft;
            const loaded = draft ?? snippet;
            if (!loaded) {
                throw fetchError ?? new Error("No source or local draft is available for this revision.");
            }
            if (discardedKey !== undefined) {
                removeKnownDraft(discardedKey, discardedValue);
            }
            generation++;
            ({ document, metadata } = loaded);
            origin = { kind: "snippet", id, revision, legacyFormat: snippet?.legacyFormat ?? loaded.legacyFormat };
            let loadedBaseline = snippet?.document.files;
            let loadedBaselineEntry = snippet?.document.entry;
            if (origin.legacyFormat) {
                const normalized = NormalizeLegacyFiles(document.files);
                const normalizedBaseline = loadedBaseline && NormalizeLegacyFiles(loadedBaseline);
                if ("files" in normalized && (!normalizedBaseline || "files" in normalizedBaseline)) {
                    document = WithNormalizedPaths(document, normalized.files);
                    loadedBaseline = snippet?.document === loaded.document ? document.files : normalizedBaseline?.files;
                    loadedBaselineEntry = snippet?.document === loaded.document ? document.entry : loadedBaselineEntry && NormalizeLegacyPath(loadedBaselineEntry);
                }
            }
            setBaseline(loadedBaseline, loadedBaselineEntry, snippet?.metadata ?? NewMetadata());
            knownDraftValue = draft?.value;
            if (draft && !isDirty()) {
                persistedEditVersion = undefined;
                flushDraft();
            } else {
                persistedEditVersion = editVersion;
            }
            onChanged.notifyObservers();
            if (!snippet) {
                reportError(new Error("Could not fetch the snippet. Restored the local draft for this revision."));
            }
        },
        setFileContent(path, content) {
            if (Object.prototype.hasOwnProperty.call(document.files, path) && document.files[path] === content) {
                return;
            }
            document = { ...document, files: { ...document.files, [path]: content } };
            trackFile(path);
            markEdited();
        },
        addFile(path, content = "") {
            const normalized = ValidateFilePath(path);
            if (Object.prototype.hasOwnProperty.call(document.files, normalized)) {
                throw new Error(`The file "${normalized}" already exists.`);
            }
            document = { ...document, files: { ...document.files, [normalized]: content } };
            trackFile(normalized);
            markEdited();
        },
        renameFile(path, nextPath) {
            if (!Object.prototype.hasOwnProperty.call(document.files, path)) {
                throw new Error(`The file "${path}" does not exist.`);
            }
            const normalized = ValidateFilePath(nextPath);
            if (normalized === path) {
                return;
            }
            if (Object.prototype.hasOwnProperty.call(document.files, normalized)) {
                throw new Error(`The file "${normalized}" already exists.`);
            }
            const files = Object.fromEntries(Object.entries(document.files).map(([file, content]) => [file === path ? normalized : file, content]));
            const renamedEntry = document.entry === path ? normalized : document.entry;
            const entry = SelectEntry(files, renamedEntry);
            document = { ...document, entry, files };
            trackFile(path);
            trackFile(normalized);
            markEdited();
        },
        removeFile(path) {
            if (!Object.prototype.hasOwnProperty.call(document.files, path)) {
                return;
            }
            if (Object.keys(document.files).length === 1) {
                throw new Error("A Playground document must contain at least one file.");
            }
            const files = Object.fromEntries(Object.entries(document.files).filter(([file]) => file !== path));
            const entry = SelectEntry(files, document.entry === path ? undefined : document.entry);
            document = { ...document, entry, files };
            trackFile(path);
            markEdited();
        },
        setMetadata(partial) {
            const next = { ...metadata, ...partial };
            if (sameMetadata(next, metadata)) {
                return;
            }
            metadata = next;
            markEdited();
        },
        saveAsync: async (resolveSnapshot) => await persistAsync(false, resolveSnapshot),
        forkAsync: async (resolveSnapshot) => await persistAsync(true, resolveSnapshot),
        dispose() {
            ownerWindow?.removeEventListener("pagehide", flushDraft);
            if (persistedEditVersion !== editVersion) {
                flushDraft();
            }
            disposed = true;
            loadRequest++;
            onChanged.clear();
        },
    };
}

/** Wires local document storage to the opt-in preview only. */
export const DocumentServiceDefinition: ServiceDefinition<[IDocumentService], [IToastService]> = {
    friendlyName: "Playground Document Service",
    produces: [DocumentServiceIdentity],
    consumes: [ToastServiceIdentity],
    /**
     * Restores local drafts and installs the V3 writer for Playground Next.
     * @param toastService Reports storage failures.
     * @returns The preview document service.
     */
    factory: (toastService) => {
        const reportError = (error: unknown) => toastService.showToast(error instanceof Error ? error.message : String(error), { intent: "error" });
        return CreateDocumentService({ getStorage: () => window.localStorage, ownerWindow: window, reportError, writeV3: WriteDocumentAsync });
    },
};
