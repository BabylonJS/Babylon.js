/// <reference types="vite/client" />

// The name must match Vite's ImportMetaEnv for declaration merging.
// eslint-disable-next-line @typescript-eslint/naming-convention
interface ImportMetaEnv {
    /** Port of the legacy Playground dev server, injected by vite.next.config.ts. Only used in development. */
    readonly PLAYGROUND_LEGACY_PORT: string;
}
