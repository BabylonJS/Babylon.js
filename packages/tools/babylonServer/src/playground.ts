import { LoadSnippet, PlaygroundDocumentRequiresPreviewError, type IPlaygroundSnippetResult, type SnippetResult } from "@tools/snippet-loader";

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
    let result: SnippetResult;
    try {
        result = await LoadSnippet(playgroundId, { moduleFormat: "esm" });
    } catch (error) {
        if (error instanceof PlaygroundDocumentRequiresPreviewError) {
            throw new Error(`Snippet "${playgroundId}" is a Playground V3 document. Babylon Server cannot run V3 documents.`, { cause: error });
        }
        throw error;
    }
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
