import { type BackendPreference } from "@tools/snippet-loader";

export {
    DocumentFormatVersion,
    ExecutionContractVersion,
    type RuntimeProfile,
    type SourceLanguage,
    type BackendPreference,
    type FrameworkChannel,
    type IFrameworkPin,
    type IResolvedDependency,
    type IResolutionSnapshot,
    type IDocumentMetadata,
    type IPlaygroundDocument,
    type DocumentOrigin,
} from "@tools/snippet-loader";

/** The backend a run actually uses, after any fallback within the same runtime. */
export type EffectiveBackend = Exclude<BackendPreference, "auto">;

/** Recursively read-only view of a value, used for service getters so consumers cannot bypass the owning service. */
export type DeepReadonly<T> = T extends (infer Item)[] ? readonly DeepReadonly<Item>[] : T extends object ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> } : T;
