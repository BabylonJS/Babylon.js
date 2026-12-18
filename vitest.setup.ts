/**
 * Vitest setup file.
 * Provides any additional global setup needed for the test suite.
 */
import { vi } from "vitest";

// Polyfill Symbol.metadata for TC39 Stage 3 decorators
// Node.js does not yet support Symbol.metadata natively
(Symbol as any).metadata ??= Symbol.for("Symbol.metadata");

// Mock optional external packages that may not be installed
vi.mock("draco3dgltf", () => ({
    DracoDecoderModule: vi.fn(),
}));

// happy-dom implements the Web Animations API, but cancelled animations reject their `finished`
// promise, which UI libraries (Fluent motion) leave unhandled during unmount. Tests never rely on
// animations, so expose no `animate` (like other DOM test environments) to keep them synchronous.
if (typeof Element !== "undefined" && "animate" in Element.prototype) {
    delete (Element.prototype as Partial<Element>).animate;
}

// Unlike jsdom, happy-dom loads subresources (e.g. video posters) over the network. Unit tests must
// not touch the network, so answer every HTTP(S) request locally with a 404.
const happyDOMSettings = (globalThis as { happyDOM?: { settings: { fetch: { interceptor: unknown } } } }).happyDOM?.settings;
if (happyDOMSettings) {
    happyDOMSettings.fetch.interceptor = {
        beforeAsyncRequest: async ({ request }: { request: Request }) => (/^https?:/.test(request.url) ? new Response(null, { status: 404 }) : undefined),
        beforeSyncRequest: ({ request }: { request: Request }) =>
            /^https?:/.test(request.url) ? { status: 404, statusText: "Not Found", ok: false, url: request.url, redirected: false, headers: new Headers(), body: null } : undefined,
    };
}
