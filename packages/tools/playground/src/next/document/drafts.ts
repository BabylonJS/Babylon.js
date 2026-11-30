import { ParsePlaygroundDocumentPayload } from "@tools/snippet-loader";

import { type DocumentOrigin, type IDocumentMetadata, type IPlaygroundDocument, DocumentFormatVersion } from "../contracts/document";

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const DraftPrefix = "babylonjs:playground-next:v3:draft:";

/**
 * Identifies the draft for one snippet revision or the unsaved workspace.
 * @param origin - The current document origin.
 * @returns The namespaced storage key.
 */
export function GetDraftKey(origin: DocumentOrigin): string {
    switch (origin.kind) {
        case "snippet":
            return `${DraftPrefix}snippet:${origin.id}#${origin.revision}`;
        case "local":
            return origin.draftKey;
        default:
            return `${DraftPrefix}new`;
    }
}

/**
 * Reads and validates stored data before it can replace the editor contents.
 * @param storage - The preview draft store.
 * @param key - The namespaced storage key.
 * @returns The saved draft, if present.
 */
export function ReadDraft(storage: DraftStorage, key: string): { document: IPlaygroundDocument; metadata: IDocumentMetadata } | undefined {
    const value = storage.getItem(key);
    if (value === null) {
        return undefined;
    }

    const draft: { code?: unknown; metadata?: Partial<IDocumentMetadata> } | null = JSON.parse(value);
    const document = ParsePlaygroundDocumentPayload({ version: DocumentFormatVersion, code: draft?.code });
    const metadata = draft?.metadata;
    if (!document || !metadata || typeof metadata.name !== "string" || typeof metadata.description !== "string" || typeof metadata.tags !== "string") {
        throw new Error("Invalid Playground preview draft.");
    }

    return { document, metadata: { name: metadata.name, description: metadata.description, tags: metadata.tags } };
}

/**
 * Stores a draft without touching any legacy storage.
 * @param storage - The preview draft store.
 * @param key - The namespaced storage key.
 * @param document - The edited document.
 * @param metadata - The edited metadata.
 */
export function WriteDraft(storage: DraftStorage, key: string, document: IPlaygroundDocument, metadata: IDocumentMetadata): void {
    storage.setItem(key, JSON.stringify({ code: JSON.stringify(document), metadata }));
}
