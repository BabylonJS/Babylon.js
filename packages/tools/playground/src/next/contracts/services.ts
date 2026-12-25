import { type ComponentType } from "react";

import { type IReadonlyObservable } from "core/index";
import { type IService } from "shared-ui-components/modularTool/modularity/serviceDefinition";

import {
    type DeepReadonly,
    type DocumentOrigin,
    type EffectiveBackend,
    type IDocumentMetadata,
    type IPlaygroundDocument,
    type IResolutionSnapshot,
    type RuntimeProfile,
} from "./document";
import { type ConsoleLevel, type IExecutionSnapshot, type IRunError, type RunState } from "./runner";

/**
 * Host-side service contracts for the preview Playground. Each stream implements one service;
 * other streams consume only these interfaces (or the mocks in `../mocks`).
 */

// ---------------------------------------------------------------------------
// Document (stream A)
// ---------------------------------------------------------------------------

export const DocumentServiceIdentity = Symbol("PlaygroundDocumentService");

/** Result of a successful save. */
export interface ISaveResult {
    /** Snippet ID without revision. */
    id: string;
    /** Saved revision. */
    revision: string;
}

/** Resolves the exact source being saved, without starting a preview. */
export type ResolveSaveSnapshot = (document: DeepReadonly<IPlaygroundDocument>, signal: AbortSignal) => Promise<IResolutionSnapshot | undefined>;

/** Owns the current document, its origin, dirty state, local drafts, and snippet load/save. */
export interface IDocumentService extends IService<typeof DocumentServiceIdentity> {
    /** The current document. Deeply read-only; change it through the service operations. */
    readonly document: DeepReadonly<IPlaygroundDocument>;
    /** Increments on new, load, or other wholesale replacement, but not on file edits, metadata changes, saves, or forks. */
    readonly documentGeneration: number;
    /** Snippet metadata. */
    readonly metadata: Readonly<IDocumentMetadata>;
    /** Where the document came from. */
    readonly origin: DeepReadonly<DocumentOrigin>;
    /** True when there are edits not captured by the last save. */
    readonly isDirty: boolean;
    /** Fires after any change to the document, metadata, origin, or dirty state. */
    readonly onChanged: IReadonlyObservable<void>;

    /** Starts a document or resumes the workspace draft. History navigation may keep the outgoing snippet draft instead of discarding it. */
    newDocument(runtime: RuntimeProfile, options?: { discardUnsavedChanges?: boolean; keepSnippetDraft?: boolean }): void;
    /** Synchronously writes any pending draft. Returns true only when the latest edits are in local storage. If absent, edits are not recoverable. */
    flushDraft?(): boolean;
    /** Loads a snippet (`"ID"` or `"ID#revision"`). Rejects if current edits cannot be kept, unless the user explicitly chose to discard them. */
    loadSnippetAsync(id: string, options?: { discardUnsavedChanges?: boolean; signal?: AbortSignal }): Promise<void>;
    /** Replaces one file's content. */
    setFileContent(path: string, content: string): void;
    /** Adds a new authored file. */
    addFile(path: string, content?: string): void;
    /** Renames an authored file and updates the entry path when needed. */
    renameFile(path: string, nextPath: string): void;
    /** Removes an authored file. The last file cannot be removed. */
    removeFile(path: string): void;
    /** Updates metadata. */
    setMetadata(metadata: Partial<IDocumentMetadata>): void;
    /** Saves a new revision of the current snippet (or a new snippet when unsaved). */
    saveAsync(resolveSnapshot?: ResolveSaveSnapshot): Promise<ISaveResult>;
    /** Saves the current document as a new, independent snippet. */
    forkAsync(resolveSnapshot?: ResolveSaveSnapshot): Promise<ISaveResult>;
}

// ---------------------------------------------------------------------------
// Editor (stream D)
// ---------------------------------------------------------------------------

export const EditorServiceIdentity = Symbol("PlaygroundEditorService");

/** A diagnostic shown in the Problems panel. */
export interface IEditorDiagnostic {
    /** Authored file path. */
    file: string;
    /** 1-based line. */
    line: number;
    /** 1-based column. */
    column: number;
    /** Message text. */
    message: string;
    /** Severity. */
    severity: "error" | "warning" | "info";
}

/** Owns Monaco models, type environments, diagnostics, and navigation. */
export interface IEditorService extends IService<typeof EditorServiceIdentity> {
    /** The editor UI. The shell renders it inside the editor pane, which owns size and layout. */
    readonly component: ComponentType;
    /** File currently shown in the editor. */
    readonly activeFile: string | undefined;
    /** Current diagnostics across all files. */
    readonly diagnostics: readonly IEditorDiagnostic[];
    /** Fires when {@link diagnostics} change. */
    readonly onDiagnosticsChanged: IReadonlyObservable<void>;
    /** Fires when {@link activeFile} changes. */
    readonly onActiveFileChanged: IReadonlyObservable<void>;

    /** Opens a file and moves the cursor to a position (1-based). */
    reveal(file: string, line?: number, column?: number): void;
    /** Formats the active file. */
    formatAsync(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Resolver (stream E)
// ---------------------------------------------------------------------------

export const ResolverServiceIdentity = Symbol("PlaygroundResolverService");

/** Compiles and resolves a document into a runnable, serializable snapshot. */
export interface IResolverService extends IService<typeof ResolverServiceIdentity> {
    /**
     * Compiles local files and resolves every import against the document's framework pin.
     * Rejects with an {@link IRunError} in the `compile` or `resolve` phase.
     */
    createSnapshotAsync(document: DeepReadonly<IPlaygroundDocument>, signal?: AbortSignal): Promise<IExecutionSnapshot>;
    /** Resolves package pins for authored generic ESM imports without compiling the document. */
    resolveTypingPinsAsync?(document: DeepReadonly<IPlaygroundDocument>, signal?: AbortSignal): Promise<IResolutionSnapshot>;
    /** Collects relative imports and file references from a package declaration without compiling it. */
    readDeclarationReferencesAsync?(source: string, signal?: AbortSignal): Promise<readonly string[]>;
}

// ---------------------------------------------------------------------------
// Run (stream B)
// ---------------------------------------------------------------------------

export const RunServiceIdentity = Symbol("PlaygroundRunService");

/** One console line captured from the runner. */
export interface IConsoleEntry {
    /** Monotonic sequence number. */
    id: number;
    /** Severity. */
    level: ConsoleLevel;
    /** Text, already bounded by the runner. */
    text: string;
    /** Capture time (ms since epoch). */
    timestamp: number;
}

/** Owns the runner frame, the run lifecycle, console capture, and run errors. */
export interface IRunService extends IService<typeof RunServiceIdentity> {
    /** Current run state. */
    readonly state: RunState;
    /** Errors from the latest run. */
    readonly errors: readonly IRunError[];
    /** Bounded console history for the latest run. */
    readonly console: readonly IConsoleEntry[];
    /** Latest frames-per-second sample, when running. */
    readonly fps: number | undefined;
    /**
     * Effective backend of the current run, after any fallback (for example WebGPU requested, WebGL2 used).
     * `undefined` when not running, or when the runtime does not own rendering (`esm-module`).
     */
    readonly backend: EffectiveBackend | undefined;
    /** Fires when state, errors, console, fps, or backend change. */
    readonly onChanged: IReadonlyObservable<void>;
    /** Fires when the bounded console history changes. */
    readonly onConsoleChanged: IReadonlyObservable<void>;
    /** Fires when the run error history changes. */
    readonly onErrorsChanged: IReadonlyObservable<void>;

    /** Attaches the runner frame to a host element (the preview pane, which owns size and layout). Returns a detach function. */
    attach(container: HTMLElement): () => void;
    /** Runs the snapshot, replacing any current run. */
    runAsync(snapshot: IExecutionSnapshot): Promise<void>;
    /** Stops and disposes the current run. */
    stopAsync(): Promise<void>;
    /** Clears the console history. */
    clearConsole(): void;
    /** Shows or hides the Inspector inside the runner. */
    setInspectorVisibleAsync(visible: boolean): Promise<void>;
}
