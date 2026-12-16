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
export function ReadDraft(storage: DraftStorage, key: string): { document: IPlaygroundDocument; metadata: IDocumentMetadata; legacyFormat: boolean; value: string } | undefined {
    const value = storage.getItem(key);
    if (value === null) {
        return undefined;
    }

    const draft: { document?: IPlaygroundDocument; legacyFormat?: boolean; code?: string; metadata?: Partial<IDocumentMetadata> } | null = JSON.parse(value);
    const source: IPlaygroundDocument | undefined = draft?.document ?? (draft?.code === undefined ? undefined : JSON.parse(draft.code));
    const legacyFormat = draft?.legacyFormat === true || (draft?.legacyFormat === undefined && draft?.code !== undefined && source?.runtime === "classic");
    let document: IPlaygroundDocument | null;
    if (legacyFormat && source?.runtime === "classic") {
        // Legacy manifests can use paths the V3 wire format disallows. Validate everything
        // against opaque file slots, then restore the exact paths used by the authored code.
        const paths = source.files && typeof source.files === "object" && !Array.isArray(source.files) ? Object.keys(source.files) : [];
        const entry = paths.indexOf(source.entry);
        document = ParsePlaygroundDocumentPayload({
            version: DocumentFormatVersion,
            code: JSON.stringify({ ...source, entry: `${entry}.js`, files: Object.fromEntries(paths.map((path, index) => [`${index}.js`, source.files[path]])) }),
        });
        if (document) {
            document = { ...document, entry: source.entry, files: source.files };
        }
    } else {
        document = ParsePlaygroundDocumentPayload({ version: DocumentFormatVersion, code: JSON.stringify(source) });
    }
    const metadata = draft?.metadata;
    if (!document || !metadata || typeof metadata.name !== "string" || typeof metadata.description !== "string" || typeof metadata.tags !== "string") {
        throw new Error("Invalid Playground preview draft.");
    }

    return { document, legacyFormat, metadata: { name: metadata.name, description: metadata.description, tags: metadata.tags }, value };
}

/**
 * Stores a draft without touching any legacy storage.
 * @param storage - The preview draft store.
 * @param key - The namespaced storage key.
 * @param document - The edited document.
 * @param metadata - The edited metadata.
 * @param legacyFormat - Whether the original snippet used legacy file paths.
 * @returns The value written to storage, for a subsequent compare-before-delete.
 */
export function WriteDraft(storage: DraftStorage, key: string, document: IPlaygroundDocument, metadata: IDocumentMetadata, legacyFormat: boolean): string {
    const value = JSON.stringify({ document, metadata, legacyFormat });
    storage.setItem(key, value);
    return value;
}
