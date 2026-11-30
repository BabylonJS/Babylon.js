import { DocumentFormatVersion, FetchSnippet, ParseSnippetResponse, type IPlaygroundSnippetResult, type ISnippetServerResponse } from "@tools/snippet-loader";

function IsV3PlaygroundSnippet(response: ISnippetServerResponse): boolean {
    const rawPayload = response.jsonPayload ?? response.payload;
    if (rawPayload === undefined) {
        return false;
    }

    try {
        const payload = JSON.parse(rawPayload);
        if (payload?.version === DocumentFormatVersion) {
            return true;
        }
        const unicode = payload?.unicode;
        const code = typeof unicode === "string" && unicode ? new TextDecoder().decode(Uint8Array.from(atob(unicode), (byte) => byte.charCodeAt(0))) : payload?.code;
        return typeof code === "string" && code.trimStart().startsWith("{") && JSON.parse(code)?.formatVersion === DocumentFormatVersion;
    } catch (error) {
        if (error instanceof SyntaxError || (error instanceof DOMException && error.name === "InvalidCharacterError")) {
            // Let the legacy parser handle non-JSON source and its existing error paths.
            return false;
        }
        throw error;
    }
}

/**
 * Loads a playground snippet by ID and returns the fully-parsed result.
 * The consumer uses `result.createEngine(canvas)` and
 * `result.createScene(engine, canvas)` to run the snippet.
 *
 * @param playgroundId - The snippet ID (e.g. "ABC123#0").
 * @returns The parsed {@link IPlaygroundSnippetResult}.
 * @throws If the snippet is a Playground V3 document or is not a playground type.
 */
export const LoadPlaygroundAsync = async (playgroundId: string): Promise<IPlaygroundSnippetResult> => {
    const response = await FetchSnippet(playgroundId);
    if (IsV3PlaygroundSnippet(response)) {
        throw new Error(`Snippet "${playgroundId}" is a Playground V3 document. Babylon Server cannot run V3 documents.`);
    }
    const result = await ParseSnippetResponse(response, playgroundId, { moduleFormat: "esm" });
    if (result.type !== "playground") {
        throw new Error(`Snippet "${playgroundId}" is not a playground snippet (type: ${result.type})`);
    }
    return result;
};

/**
 * Extracts the playground ID from the current URL hash or query string.
 *
 * @returns The playground snippet ID, or an empty string if not found.
 */
export const GetPlaygroundId = () => {
    if (location.hash) {
        return location.hash.substring(1);
    } else {
        if (location.href.indexOf("pg=") > -1) {
            return location.href.split("pg=")[1];
        }
    }
    return "";
};
