import { EventEmitter } from "events";
import * as path from "path";

const startupTimeout = 30_000;
type PageFunction<Arg, R> = string | ((arg: Arg) => R | Promise<R>);

export interface NativePageTransport {
    request(method: string, fields: string[], timeoutMs: number): Promise<Buffer>;
    abort(error: Error): void;
    close(): Promise<void>;
}

interface NativePageTransportModule {
    createTransport(onConsole: (level: string, text: string) => void, signal: AbortSignal): Promise<NativePageTransport>;
}

function isTransportModule(value: unknown): value is NativePageTransportModule {
    return typeof value === "object" && value !== null && "createTransport" in value && typeof value.createTransport === "function";
}

export class NativeConsoleMessage {
    public constructor(
        private readonly messageType: string,
        private readonly messageText: string
    ) {}

    public type(): string {
        return this.messageType;
    }

    public text(): string {
        return this.messageText;
    }

    public toString(): string {
        return this.messageText;
    }
}

export class NativePage {
    private readonly events = new EventEmitter();
    private defaultTimeout = 30_000;
    private closed = false;
    private terminalError?: Error;
    private closePromise?: Promise<void>;
    private transport!: NativePageTransport;

    private constructor() {}

    public static async launch(): Promise<NativePage> {
        const transportModulePath = process.env.BABYLON_NATIVE_TRANSPORT;
        if (!transportModulePath) {
            throw new Error("BABYLON_NATIVE_TRANSPORT must point to a module that connects to the native host.");
        }

        const transportModule: unknown = require(path.resolve(transportModulePath));
        if (!isTransportModule(transportModule)) {
            throw new Error("BABYLON_NATIVE_TRANSPORT must export createTransport(onConsole, signal).");
        }
        const timeout = Number(process.env.BABYLON_NATIVE_STARTUP_TIMEOUT_MS || startupTimeout);
        if (!Number.isSafeInteger(timeout) || timeout <= 0) {
            throw new Error("BABYLON_NATIVE_STARTUP_TIMEOUT_MS must be a positive integer.");
        }

        const page = new NativePage();
        page.transport = await transportModule.createTransport((level, text) => {
            page.events.emit("console", new NativeConsoleMessage(level, text));
        }, AbortSignal.timeout(timeout));
        return page;
    }

    public async evaluate<R, Arg>(pageFunction: PageFunction<Arg, R>, arg: Arg): Promise<R>;
    public async evaluate<R>(pageFunction: PageFunction<void, R>, arg?: unknown): Promise<R>;
    public async evaluate<R, Arg>(pageFunction: PageFunction<Arg, R>, arg?: Arg): Promise<R> {
        const serializedArg = arg === undefined ? "undefined" : JSON.stringify(arg);
        if (serializedArg === undefined) {
            throw new Error("NativePage.evaluate only supports JSON-serializable arguments.");
        }

        const invocation = typeof pageFunction === "string" ? `(0, eval)(${JSON.stringify(pageFunction)})` : `(${pageFunction.toString()})(${serializedArg})`;
        const source = `(async () => { const value = await ${invocation}; return JSON.stringify({ value }); })()`;
        const payload = await this.request("EVALUATE", [Buffer.from(source).toString("base64")]);
        const envelope = JSON.parse(payload.toString("utf8"));
        return envelope.value;
    }

    public async setViewportSize(viewportSize: { width: number; height: number }): Promise<void> {
        if (!Number.isInteger(viewportSize.width) || viewportSize.width <= 0 || !Number.isInteger(viewportSize.height) || viewportSize.height <= 0) {
            throw new Error(`Invalid native viewport size: ${viewportSize.width}x${viewportSize.height}`);
        }
        await this.request("RESIZE", [viewportSize.width.toString(), viewportSize.height.toString()]);
    }

    public async goto(_url: string, _options?: { timeout?: number }): Promise<null> {
        return null;
    }

    public async waitForSelector(selector: string, _options?: { timeout?: number }): Promise<null> {
        if (selector !== "#babylon-canvas") {
            throw new Error(`NativePage has no DOM and cannot wait for selector "${selector}".`);
        }
        return null;
    }

    public async waitForFunction<R, Arg>(pageFunction: PageFunction<Arg, R>, arg?: Arg): Promise<void> {
        const deadline = this.defaultTimeout === 0 ? Number.POSITIVE_INFINITY : Date.now() + this.defaultTimeout;
        const serializedArg = arg === undefined ? "undefined" : JSON.stringify(arg);
        if (serializedArg === undefined) {
            throw new Error("NativePage.waitForFunction only supports JSON-serializable arguments.");
        }
        const invocation = typeof pageFunction === "string" ? `(0, eval)(${JSON.stringify(pageFunction)})` : `(${pageFunction.toString()})(${serializedArg})`;
        const source = `(async () => JSON.stringify({ value: !!(await ${invocation}) }))()`;
        while (!JSON.parse((await this.request("EVALUATE", [Buffer.from(source).toString("base64")])).toString("utf8")).value) {
            if (Date.now() >= deadline) {
                throw new Error(`NativePage.waitForFunction timed out after ${this.defaultTimeout}ms.`);
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }

    public setDefaultTimeout(timeout: number): void {
        if (!Number.isFinite(timeout) || timeout < 0) {
            throw new Error(`Invalid native page timeout: ${timeout}`);
        }
        this.defaultTimeout = timeout;
    }

    public on(event: "console", listener: (message: NativeConsoleMessage) => void): this {
        this.events.on(event, listener);
        return this;
    }

    public off(event: "console", listener: (message: NativeConsoleMessage) => void): this {
        this.events.off(event, listener);
        return this;
    }

    public screenshot(): Promise<Buffer> {
        return this.request("SCREENSHOT");
    }

    public abort(error: Error): void {
        this.terminalError ??= error;
        this.transport.abort(this.terminalError);
    }

    public async close(): Promise<void> {
        if (this.closed) {
            return this.closePromise;
        }
        this.closed = true;
        this.terminalError ??= new Error("BabylonNative is closing.");
        this.closePromise = this.transport.close();
        return this.closePromise;
    }

    private request(method: string, fields: string[] = []): Promise<Buffer> {
        if (this.terminalError || this.closed) {
            return Promise.reject(this.terminalError ?? new Error("BabylonNative is closed."));
        }
        return this.transport.request(method, fields, this.defaultTimeout || 100_000);
    }
}
