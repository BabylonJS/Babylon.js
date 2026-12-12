import { type BridgeCommandDescriptor } from "shared-ui-components/modularTool/services/cli/bridgeCommandRegistry";
import { GlobalState, type InspectorV2Module } from "../../src/globalState";
import { MakePlaygroundCommandServiceDefinition } from "../../src/tools/playgroundCommandService";

vi.mock("../../src/tools/utilities", () => ({
    Utilities: {
        ReadBoolFromStore: (_key: string, defaultValue: boolean) => defaultValue,
        ReadStringFromStore: (_key: string, defaultValue: string) => defaultValue,
    },
}));

describe("Playground command bridge", () => {
    it("reports the V3 notice instead of triggering Run or returning errors from the stale source", async () => {
        const state = new GlobalState();
        const commands = new Map<string, BridgeCommandDescriptor>();
        const registry = {
            addCommand(command: BridgeCommandDescriptor) {
                commands.set(command.id, command);
                return { dispose: () => commands.delete(command.id) };
            },
        };
        const inspector = { BridgeCommandRegistryIdentity: Symbol("BridgeCommandRegistry") } as InspectorV2Module;
        const service = MakePlaygroundCommandServiceDefinition(state, inspector).factory(registry);
        const run = vi.fn();
        state.onRunRequiredObservable.add(run);
        state.onErrorObservable.notifyObservers({ message: "Old compile error" });
        const diagnostics = vi.spyOn(state, "getDiagnostics");
        const notice = "This V3 snippet cannot run in the legacy Playground.";
        state.setUnsupportedPlaygroundDocument(notice);
        vi.useFakeTimers();
        try {
            await expect(commands.get("run-playground")!.executeAsync({})).rejects.toThrow(notice);
            expect(JSON.parse(await commands.get("get-errors")!.executeAsync({}))).toEqual({ compileErrors: [], runtimeError: { message: notice } });
            await vi.runAllTimersAsync();
            expect(diagnostics).not.toHaveBeenCalled();
            expect(run).not.toHaveBeenCalled();

            state.setUnsupportedPlaygroundDocument(null);
            await expect(commands.get("run-playground")!.executeAsync({})).resolves.toBe("Run triggered.");
            await vi.runAllTimersAsync();
            expect(run).toHaveBeenCalledOnce();
        } finally {
            service?.dispose?.();
            vi.useRealTimers();
        }
    });
});
