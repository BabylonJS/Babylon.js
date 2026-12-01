/**
 * Draft of the modern Playground document (format version 3).
 *
 * Owned by stream A. Once the codec lands in `@tools/snippet-loader`, these types move there
 * and this module re-exports them, so snippet-loader stays the single schema authority.
 * Legacy V1/V2 payloads keep their historical meaning; nothing here changes how they load.
 */

/** Current modern document format version. */
export const DocumentFormatVersion = 3;

/** Version of the runner entry contract a document was authored against. */
export const ExecutionContractVersion = 1;

/**
 * How a document executes.
 * - `classic`: legacy BABYLON-global snippets (V1/V2), run through the compatibility path.
 * - `babylon-esm`: ESM Babylon.js snippets exporting `createScene` (and optionally `createEngine`).
 * - `esm-module`: generic ESM snippets that manage their own engine (for example `@babylonjs/lite-gl`).
 * A `lite` profile is reserved for later Babylon Lite consolidation.
 */
export type RuntimeProfile = "classic" | "babylon-esm" | "esm-module";

/** Authoring language of the document sources. */
export type SourceLanguage = "JS" | "TS";

/** Requested rendering backend. `auto` lets the runtime pick the best supported option. */
export type BackendPreference = "auto" | "webgl2" | "webgpu" | "webgl1";

/** The backend a run actually uses, after any fallback within the same runtime. */
export type EffectiveBackend = Exclude<BackendPreference, "auto">;

/** Recursively read-only view of a value, used for service getters so consumers cannot bypass the owning service. */
export type DeepReadonly<T> = T extends (infer Item)[] ? readonly DeepReadonly<Item>[] : T extends object ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> } : T;

/** Where framework packages come from. Only `stable` with an exact version is reproducible. */
export type FrameworkChannel = "stable" | "preview" | "snapshot" | "local";

/** The framework build a document runs against. */
export interface IFrameworkPin {
    /** Distribution channel. */
    channel: FrameworkChannel;
    /** Exact version for `stable` (for example `"9.38.0"`). */
    version?: string;
    /** Snapshot reference for `snapshot` (for example `"refs/pull/123/merge"`). */
    snapshot?: string;
}

/** One resolved module dependency. */
export interface IResolvedDependency {
    /** The bare specifier as written by the user (for example `"@babylonjs/core"`). */
    specifier: string;
    /** Exact resolved version, when the source is a versioned package. */
    version?: string;
    /** Absolute URL recorded for replay. For framework deep imports this is the canonical bundle URL; use the execution snapshot's import map for the executable target. */
    url: string;
    /** False for mutable sources (unversioned URLs, local builds) that cannot be reproduced later. */
    immutable: boolean;
}

/** The dependency graph captured when a document was run or saved. */
export interface IResolutionSnapshot {
    /** Version of the resolver policy that produced this snapshot. */
    policyVersion: number;
    /** Resolved dependencies keyed by specifier. */
    dependencies: Record<string, IResolvedDependency>;
}

/** User-facing snippet metadata. All fields are optional to share. */
export interface IDocumentMetadata {
    /** Snippet title. */
    name: string;
    /** Snippet description. */
    description: string;
    /** Comma-separated tags. */
    tags: string;
}

/** A modern Playground document. */
export interface IPlaygroundDocument {
    /** Always {@link DocumentFormatVersion}. */
    formatVersion: typeof DocumentFormatVersion;
    /** Execution contract version; see {@link ExecutionContractVersion}. */
    executionContract: number;
    /** How the document executes. */
    runtime: RuntimeProfile;
    /** Authoring language. */
    language: SourceLanguage;
    /** Entry file path, relative to the project root (for example `"index.ts"`). */
    entry: string;
    /** Source files keyed by relative path. */
    files: Record<string, string>;
    /** Requested backend. */
    backend: BackendPreference;
    /** Framework build to run against. */
    framework: IFrameworkPin;
    /** Explicit user import mappings (specifier to URL). */
    imports: Record<string, string>;
    /** Dependency graph captured at save time. Absent for unsaved or legacy documents. */
    resolution?: IResolutionSnapshot;
    /** Base URL for relative asset paths. Absent means the historical Playground base. */
    assetBase?: string;
}

/** Where the document in the editor came from. */
export type DocumentOrigin =
    { kind: "new" } | { kind: "snippet"; id: string; revision: string; legacyFormat: boolean } | { kind: "local"; draftKey: string } | { kind: "file"; name: string };
