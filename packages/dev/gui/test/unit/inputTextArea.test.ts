import { describe, expect, it, vi } from "vitest";
import { type IKeyboardEvent } from "core/Events/deviceInputEvents";
import { InputTextArea } from "../../src/2D/controls/inputTextArea";

function pressKey(input: InputTextArea, code: string, key: string, shiftKey = false): void {
    input.processKeyboard({ code, key, shiftKey, preventDefault: vi.fn() } as unknown as IKeyboardEvent);
}

function createClipboardEvent(data = ""): ClipboardEvent {
    return {
        clipboardData: {
            types: ["text/plain"],
            getData: () => data,
            setData: vi.fn(),
        },
    } as unknown as ClipboardEvent;
}

/**
 * Creates a text area with "hello world", selects "hello" with the keyboard and cuts it.
 */
function cutFirstWord(): InputTextArea {
    const input = new InputTextArea("test", "hello world");
    const internal = input as any;
    internal._host = { clipboardData: "", markAsDirty: vi.fn() };

    for (let i = 0; i < 5; i++) {
        pressKey(input, "ArrowRight", "ArrowRight", true);
    }
    // Rendering the selection stores its text
    input.highlightedText = input.text.substring(internal._cursorInfo.globalStartIndex, internal._cursorInfo.globalEndIndex);
    internal._onCutText(createClipboardEvent());

    return input;
}

describe("InputTextArea cut", () => {
    it("removes the selected text and copies it to the clipboard", () => {
        const input = cutFirstWord();

        expect(input.text).toBe(" world");
        expect(input._host.clipboardData).toBe("hello");
    });

    it("types at the cursor after a cut, without replacing the text that follows", () => {
        const input = cutFirstWord();

        pressKey(input, "KeyA", "a");

        expect(input.text).toBe("a world");
    });

    it("pastes the text back at the same place after a cut", () => {
        const input = cutFirstWord();

        (input as any)._onPasteText(createClipboardEvent("hello"));

        expect(input.text).toBe("hello world");
    });
});
