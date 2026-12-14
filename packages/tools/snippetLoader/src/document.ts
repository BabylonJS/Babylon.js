import { DecodeBase64ToStringStrict } from "./parseDataSnippetResponse";
import { IsProjectRelativePath } from "./projectRelativePath";
import { type IPlaygroundPayload, type ISnippetMetadata, type ISnippetServerResponse } from "./types";
import { EncodeUnicode } from "./unicode";

/** Current modern Playground document format version. */
export const DocumentFormatVersion = 3;

/** Version of the runner entry contract a document was authored against. */
export const ExecutionContractVersion = 1;

/**
 * How a document executes.
 * - `classic`: legacy BABYLON-global snippets (V1/V2), run through the compatibility path.
 * - `babylon-esm`: ESM Babylon.js snippets exporting `createScene` (and optionally `createEngine`).
 * - `esm-module`: generic ESM snippets that manage their own engine.
 */
export type RuntimeProfile = "classic" | "babylon-esm" | "esm-module";

/** Authoring language of the document sources. */
export type SourceLanguage = "JS" | "TS";

/** Requested rendering backend. `auto` lets the runtime pick the best supported option. */
export type BackendPreference = "auto" | "webgl2" | "webgpu" | "webgl1";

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
    /** Existing pins are replay hints; resolution did not verify the current source. */
    incomplete?: true;
}

/** User-facing snippet metadata. */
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

/** The V3 document payload stored inside the existing snippet envelope. */
export interface IPlaygroundDocumentPayload extends IPlaygroundPayload {
    /** Always {@link DocumentFormatVersion}. */
    version: typeof DocumentFormatVersion;
}

function IsRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function IsStringRecord(value: unknown): value is Record<string, string> {
    return IsRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

// Exact SemVer, including optional prerelease and build identifiers.
const ExactVersion =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?(?:\+[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/;

function IsFrameworkPin(value: unknown): value is IFrameworkPin {
    if (!IsRecord(value) || (value.channel !== "stable" && value.channel !== "preview" && value.channel !== "snapshot" && value.channel !== "local")) {
        return false;
    }

    const { channel, version, snapshot } = value;
    if ((version !== undefined && typeof version !== "string") || (snapshot !== undefined && typeof snapshot !== "string")) {
        return false;
    }

    switch (channel) {
        case "stable":
            return version !== undefined && version.trim() === version && ExactVersion.test(version);
        case "snapshot":
            return snapshot !== undefined && snapshot.trim().length > 0;
        default:
            return true;
    }
}

function IsAbsoluteUrl(value: string): boolean {
    try {
        return new URL(value).protocol !== "";
    } catch {
        return false;
    }
}

function IsResolutionSnapshot(value: unknown): value is IResolutionSnapshot {
    if (!IsRecord(value) || !Number.isInteger(value.policyVersion) || !IsRecord(value.dependencies) || (value.incomplete !== undefined && value.incomplete !== true)) {
        return false;
    }

    return Object.entries(value.dependencies).every(
        ([specifier, dependency]) =>
            IsRecord(dependency) &&
            specifier.length > 0 &&
            dependency.specifier === specifier &&
            (dependency.version === undefined || typeof dependency.version === "string") &&
            typeof dependency.url === "string" &&
            IsAbsoluteUrl(dependency.url) &&
            typeof dependency.immutable === "boolean"
    );
}

function AssertPlaygroundDocument(value: unknown): asserts value is IPlaygroundDocument {
    if (!IsRecord(value) || value.formatVersion !== DocumentFormatVersion) {
        throw new Error(`Expected a Playground document with formatVersion ${DocumentFormatVersion}.`);
    }
    if (typeof value.executionContract !== "number" || !Number.isInteger(value.executionContract) || value.executionContract < 1) {
        throw new Error("Playground document executionContract must be a positive integer.");
    }
    if (value.runtime !== "classic" && value.runtime !== "babylon-esm" && value.runtime !== "esm-module") {
        throw new Error("Playground document runtime is invalid.");
    }
    if (value.language !== "JS" && value.language !== "TS") {
        throw new Error("Playground document language is invalid.");
    }
    if (!IsStringRecord(value.files) || !Object.keys(value.files).every(IsProjectRelativePath)) {
        throw new Error("Playground document files must use project-relative paths and contain source strings.");
    }
    if (typeof value.entry !== "string" || !Object.prototype.hasOwnProperty.call(value.files, value.entry)) {
        throw new Error("Playground document entry must identify a source file.");
    }
    if (value.backend !== "auto" && value.backend !== "webgl2" && value.backend !== "webgpu" && value.backend !== "webgl1") {
        throw new Error("Playground document backend is invalid.");
    }
    if (!IsFrameworkPin(value.framework)) {
        throw new Error("Playground document framework pin is invalid.");
    }
    if (!IsStringRecord(value.imports)) {
        throw new Error("Playground document imports must map specifiers to URLs.");
    }
    if (value.resolution !== undefined && !IsResolutionSnapshot(value.resolution)) {
        throw new Error("Playground document resolution snapshot is invalid.");
    }
    if (value.assetBase !== undefined && typeof value.assetBase !== "string") {
        throw new Error("Playground document assetBase must be a string.");
    }
}

/**
 * Builds a V3 inner payload for storage in the existing snippet envelope.
 *
 * @param document - The modern Playground document.
 * @returns The inner payload object.
 */
export function BuildPlaygroundDocumentPayload(document: IPlaygroundDocument): IPlaygroundDocumentPayload {
    AssertPlaygroundDocument(document);
    const code = JSON.stringify(document);
    return {
        code,
        unicode: EncodeUnicode(code),
        version: DocumentFormatVersion,
    };
}

/**
 * Builds an existing-format snippet envelope containing a V3 document.
 *
 * This only builds data; it does not write to the snippet server.
 *
 * @param document - The modern Playground document.
 * @param metadata - Optional snippet metadata.
 * @returns A snippet server response-shaped envelope.
 */
export function BuildPlaygroundDocumentEnvelope(document: IPlaygroundDocument, metadata?: Partial<ISnippetMetadata>): ISnippetServerResponse {
    return {
        payload: JSON.stringify(BuildPlaygroundDocumentPayload(document)),
        name: metadata?.name ?? "",
        description: metadata?.description ?? "",
        tags: metadata?.tags ?? "",
    };
}

/**
 * Parses a V3 document from an inner snippet payload.
 *
 * @param payload - Parsed inner payload data.
 * @returns The V3 document, or `null` when the payload is not V3.
 */
export function ParsePlaygroundDocumentPayload(payload: unknown): IPlaygroundDocument | null {
    if (!IsRecord(payload) || payload.version !== DocumentFormatVersion) {
        return null;
    }

    const { code, unicode } = payload;
    if (typeof code !== "string") {
        throw new Error("Playground V3 payload code must be a string.");
    }
    if (unicode !== undefined && typeof unicode !== "string") {
        throw new Error("Playground V3 payload unicode must be a string.");
    }

    let source = code;
    if (unicode !== undefined) {
        try {
            source = DecodeBase64ToStringStrict(unicode);
        } catch (error) {
            throw new Error("Playground V3 payload unicode must be valid Base64-encoded UTF-8.", { cause: error });
        }
    }
    let document: unknown;
    try {
        document = JSON.parse(source);
    } catch {
        throw new Error("Playground V3 payload code must contain valid JSON.");
    }
    AssertPlaygroundDocument(document);
    return document;
}

/**
 * Parses a V3 document from the existing snippet server envelope.
 *
 * @param response - The raw snippet server response.
 * @returns The V3 document, or `null` when the snippet is not V3.
 */
export function ParsePlaygroundDocumentResponse(response: ISnippetServerResponse): IPlaygroundDocument | null {
    const rawPayload = response.jsonPayload ?? response.payload;
    if (rawPayload === undefined) {
        return null;
    }

    let payload: unknown;
    try {
        payload = JSON.parse(rawPayload);
    } catch {
        return null;
    }
    return ParsePlaygroundDocumentPayload(payload);
}
