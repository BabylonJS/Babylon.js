import { DecodeBase64ToStringStrict } from "./parseDataSnippetResponse";
import { IsProjectRelativePath } from "./projectRelativePath";
import { type ISnippetMetadata, type ISnippetServerResponse, type IV2Manifest } from "./types";

/** A manifest tagged by the Babylon Lite Playground. */
export interface IBabylonLiteManifest extends IV2Manifest {
    /** Babylon Lite writes the V2 wire format. */
    v: 2;
    /** Explicit marker distinguishing Lite from classic V2 documents. */
    kind: "babylon-lite";
}

/** An authored Lite document, without any executable legacy functions. */
export interface IBabylonLiteSnippet {
    /** The source manifest. */
    manifest: IBabylonLiteManifest;
    /** User-facing metadata from the snippet envelope. */
    metadata: ISnippetMetadata;
}

function TryParseObject(json: string | undefined): Record<string, unknown> | null {
    if (json === undefined) {
        return null;
    }

    try {
        const value: unknown = JSON.parse(json);
        if (typeof value === "object" && value !== null && !Array.isArray(value)) {
            return value as Record<string, unknown>;
        }
    } catch (error) {
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
    }

    return null;
}

function IsStringMap(value: unknown): value is Record<string, string> {
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((item) => typeof item === "string");
}

/**
 * Reads a Babylon Lite Playground snippet without transpiling or executing its sources.
 * The legacy loader continues to treat this envelope as V2.
 *
 * @param response - The raw snippet server envelope.
 * @returns The Lite source and metadata, or `null` when the manifest is not tagged as Lite.
 * @throws If a tagged Lite manifest is malformed or its format version is unsupported.
 */
export function ParseBabylonLiteSnippetResponse(response: ISnippetServerResponse): IBabylonLiteSnippet | null {
    const payload = TryParseObject(response.jsonPayload ?? response.payload);
    let code = payload?.code;
    let unicodeError: Error | undefined;
    if (payload?.unicode !== undefined) {
        if (typeof payload.unicode !== "string") {
            unicodeError = new Error("Babylon Lite Playground payload unicode must be a Base64-encoded UTF-8 string.");
        } else if (payload.unicode !== "") {
            try {
                code = DecodeBase64ToStringStrict(payload.unicode);
            } catch (error) {
                if (!(error instanceof TypeError) && (!(error instanceof DOMException) || error.name !== "InvalidCharacterError")) {
                    throw error;
                }
                unicodeError = new Error("Babylon Lite Playground payload unicode must be a Base64-encoded UTF-8 string.", { cause: error });
            }
        }
    }
    const manifest = TryParseObject(typeof code === "string" ? code : undefined);
    if (manifest?.kind !== "babylon-lite") {
        return null;
    }
    if (unicodeError) {
        throw unicodeError;
    }

    const { v, kind, language, entry, files, imports, cdnBase } = manifest;
    if (v !== 2) {
        throw new Error("Unsupported Babylon Lite Playground manifest version.");
    }
    if (
        (language !== "TS" && language !== "JS") ||
        typeof entry !== "string" ||
        !entry ||
        !IsStringMap(files) ||
        !Object.keys(files).every(IsProjectRelativePath) ||
        !Object.prototype.hasOwnProperty.call(files, entry) ||
        !IsStringMap(imports) ||
        (cdnBase !== undefined && typeof cdnBase !== "string")
    ) {
        throw new Error("Invalid Babylon Lite Playground manifest.");
    }

    return {
        manifest: { v, kind, language, entry, files, imports, cdnBase },
        metadata: { name: response.name ?? "", description: response.description ?? "", tags: response.tags ?? "" },
    };
}
