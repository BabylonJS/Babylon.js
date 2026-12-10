/* eslint-disable jsdoc/require-jsdoc */

import { Utilities } from "./tools/utilities";
import { type CompilationError } from "./components/errorDisplayComponent";
import { Observable, type Nullable } from "@dev/core";
import { type V2Runner } from "./tools/monaco/run/runner";
import { type V2Manifest } from "./tools/snippet";

export enum EditionMode {
    Desktop,
    CodeOnly,
    RenderingOnly,
}

export enum RuntimeMode {
    Editor = 0,
    Full = 1,
    Frame = 2,
}

/**
 * Optional payload for onSaveRequiredObservable that allows callers to
 * supply metadata and bypass the metadata dialog.
 */
export interface ISaveOptions {
    /** Snippet title. Defaults to empty string if not provided. */
    title?: string;
    /** Snippet description. Defaults to empty string if not provided. */
    description?: string;
    /** Snippet tags. Defaults to empty string if not provided. */
    tags?: string;
}

export interface IEngineSwitchDialogOptions {
    currentEngine: string;
    targetEngine: string;
}

export interface IEngineSwitchDialogRequest extends IEngineSwitchDialogOptions {
    resolve: (shouldSwitch: boolean) => void;
}

/**
 * A diagnostic marker from the editor.
 */
export interface IDiagnosticInfo {
    /** The file name. */
    file: string;
    /** The diagnostic message. */
    message: string;
    /** The severity: "error", "warning", or "info". */
    severity: "error" | "warning" | "info";
    /** The line number. */
    line: number;
    /** The column number. */
    column: number;
}

export interface IRunOptions {
    /** Skip TypeScript diagnostics for this run (e.g. initial snippet hydration). */
    skipDiagnostics?: boolean;
}

export interface IGetRunnableOptions extends IRunOptions {
    /** Returns false once the requesting run has been superseded or has failed. */
    isRunActive?: () => boolean;
    /** Optional abort signal to cancel in-flight compilation when runnable preparation times out or fails. */
    signal?: AbortSignal;
}

/**
 * The Inspector v2 UMD module shape, combining its legacy and main exports.
 */
export type InspectorV2Module = typeof import("inspector/legacy/legacy") & typeof import("inspector/index");

export class GlobalState {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    public readonly MobileSizeTrigger = 1024;
    // eslint-disable-next-line @typescript-eslint/naming-convention
    public SnippetServerUrl = "https://snippet.babylonjs.com";
    public currentCode!: string;

    // eslint-disable-next-line @typescript-eslint/naming-convention
    public getRunnable: (options?: IGetRunnableOptions) => Promise<V2Runner> = async () => {
        throw new Error("Must be set in runtime");
    };
    public getDiagnostics: () => IDiagnosticInfo[] = () => [];
    currentRunner?: V2Runner | null;

    public language = Utilities.ReadStringFromStore("language", "JS");
    public fpsElement!: HTMLDivElement;
    public mobileDefaultMode = EditionMode.RenderingOnly;
    public runtimeMode = RuntimeMode.Editor;
    public version: string = "";
    public bundles: string[] = [];

    public currentSnippetTitle = "";
    public currentSnippetDescription = "";
    public currentSnippetTags = "";
    public currentSnippetToken = "";
    public currentSnippetRevision = "";
    public files: Record<string, string> = {};

    /** Active file path (internal) */
    public activeFilePath: string = Utilities.ReadStringFromStore("language", "JS") === "JS" ? "index.js" : "index.ts";
    /** Import map for V2 multi-file */
    public importsMap: Record<string, string> = {};
    /** Entry file for execution */
    public entryFilePath: string = Utilities.ReadStringFromStore("language", "JS") === "JS" ? "index.js" : "index.ts";
    /** Manual tab order */
    public filesOrder: string[] = [];

    public openEditors: string[] = []; // paths that are open in tabs
    public activeEditorPath: string | undefined; // current active tab
    public onOpenEditorsChangedObservable: Observable<void> = new Observable<void>();
    public onActiveEditorChangedObservable: Observable<void> = new Observable<void>();

    public onEngineChangedObservable = new Observable<string | void>();
    public onRunRequiredObservable = new Observable<IRunOptions | void>();
    /** Notifies the renderer that loaded editor content is ready for the auto-run check. */
    public onEditorContentReadyObservable = new Observable<IRunOptions | void>();
    public onRunExecutedObservable = new Observable<void>();
    public onSavedObservable = new Observable<void>();
    public onNewRequiredObservable = new Observable<void>();
    public onInsertSnippetRequiredObservable = new Observable<string>();
    public onClearRequiredObservable = new Observable<void>();
    public onSaveRequiredObservable = new Observable<ISaveOptions | void>();
    public onLocalSaveRequiredObservable = new Observable<void>();
    public onLoadRequiredObservable = new Observable<string>();
    public onLocalLoadRequiredObservable = new Observable<void>();
    public onErrorObservable = new Observable<Nullable<CompilationError>>();
    public onMobileDefaultModeChangedObservable = new Observable<void>();
    public onDisplayWaitRingObservable = new Observable<boolean>();
    public onDisplayMetadataObservable = new Observable<boolean>();
    public onMetadataUpdatedObservable = new Observable<void>();
    public onMetadataWindowHiddenObservable = new Observable<boolean>();
    public onDownloadRequiredObservable = new Observable<void>();
    public onInspectorRequiredObservable = new Observable<void>();
    public onFormatCodeRequiredObservable = new Observable<void>();
    public onFullcreenRequiredObservable = new Observable<void>();
    public onEditorFullcreenRequiredObservable = new Observable<void>();
    public onMinimapChangedObservable = new Observable<boolean>();
    public onEditorDisplayChangedObservable = new Observable<boolean>();
    public onThemeChangedObservable = new Observable<void>();
    public onFontSizeChangedObservable = new Observable<void>();
    public onLanguageChangedObservable = new Observable<void>();
    public onNavigateRequiredObservable = new Observable<{
        lineNumber: number;
        column: number;
    }>();
    public onExamplesDisplayChangedObservable = new Observable<void>();
    public onQRCodeRequiredObservable = new Observable<boolean>();
    public onNewDropdownButtonClicked = new Observable<any>();
    public onFilesChangedObservable = new Observable<void>();
    public onActiveFileChangedObservable = new Observable<void>();
    public onManifestChangedObservable = new Observable<void>();
    public onFilesOrderChangedObservable = new Observable<void>();
    public onV2HydrateRequiredObservable = new Observable<V2Manifest>();
    public onEngineSwitchDialogRequiredObservable = new Observable<IEngineSwitchDialogRequest>();

    public loadingCodeInProgress = false;
    public documentGeneration = 0;
    public unsupportedPlaygroundDocument: string | null = null;
    public onUnsupportedPlaygroundDocumentChangedObservable = new Observable<string | null>();
    public onDocumentResetObservable = new Observable<void>();
    public onRestoreUntitledDocumentObservable = new Observable<void>();
    public onLegacyRuntimeStalledObservable = new Observable<boolean>(undefined, true);
    public onCodeLoaded = new Observable<string>();
    /** URL-requested suppression that lasts until the first explicit Run. */
    public doNotRun = false;

    public setUnsupportedPlaygroundDocument(message: string | null) {
        if (this.unsupportedPlaygroundDocument !== message) {
            this.unsupportedPlaygroundDocument = message;
            this.onUnsupportedPlaygroundDocumentChangedObservable.notifyObservers(message);
        }
    }

    public resetDocument(pushHistoryEntry = false) {
        this.documentGeneration++;
        const url = new URL(location.href);
        url.hash = "";
        if (url.pathname.includes("/pg/")) {
            url.pathname = url.pathname.slice(0, url.pathname.indexOf("/pg/") + 1);
        }
        if (url.searchParams.has("pg")) {
            url.searchParams.delete("pg");
            url.searchParams.delete("revision");
        }
        if (url.href !== location.href) {
            if (pushHistoryEntry) {
                history.pushState({ ...history.state, playgroundUntitled: true }, "", url);
            } else {
                history.replaceState(history.state, "", url);
            }
        }
        this.currentSnippetToken = "";
        this.currentSnippetRevision = "";
        if (this.loadingCodeInProgress) {
            this.loadingCodeInProgress = false;
            this.onDisplayWaitRingObservable.notifyObservers(false);
        }
        this.setUnsupportedPlaygroundDocument(null);
        this.onDocumentResetObservable.notifyObservers();
    }

    public async showEngineSwitchDialogAsync(options: IEngineSwitchDialogOptions): Promise<boolean> {
        return await new Promise((resolve) => {
            this.onEngineSwitchDialogRequiredObservable.notifyObservers({ ...options, resolve });
        });
    }
}
