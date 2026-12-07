interface IShaderCodeScan {
    parenthesisDepth: number;
    blockCommentDepth: number;
    /** Where the line comment starts in the last scanned fragment, -1 if there is none */
    lineCommentIndex: number;
}

/** @internal */
export class ShaderCodeCursor {
    private _lines: string[] = [];
    private _comments = new Set<number>();
    /** Block comments nest in WGSL, not in GLSL. To be set before the lines */
    nestedBlockComments = false;
    lineIndex: number;

    get currentLine(): string {
        return this._lines[this.lineIndex];
    }

    /** The current line is a line comment that followed code: text to write out, not to read */
    get currentLineIsComment(): boolean {
        return this._comments.has(this.lineIndex);
    }

    get canRead(): boolean {
        return this.lineIndex < this._lines.length - 1;
    }

    set lines(value: string[]) {
        this._lines.length = 0;
        this._comments.clear();
        let blockCommentDepth = 0;

        for (const line of value) {
            // Skip empty lines
            if (!line || line === "\r") {
                continue;
            }

            // Block comments can span lines, so track them across every line
            const startBlockCommentDepth = blockCommentDepth;
            const lineScan: IShaderCodeScan = { parenthesisDepth: 0, blockCommentDepth: startBlockCommentDepth, lineCommentIndex: -1 };
            this._scanCode(lineScan, line);
            blockCommentDepth = lineScan.blockCommentDepth;

            // Prevent removing line break in macros.
            if (line[0] === "#") {
                this._lines.push(line);
                continue;
            }

            // Do not split single line comments
            const trimmedLine = line.trim();

            if (!trimmedLine) {
                continue;
            }

            if (trimmedLine.startsWith("//")) {
                this._lines.push(line);
                continue;
            }

            // Work with semicolon in the line
            const semicolonIndex = trimmedLine.indexOf(";");

            if (semicolonIndex === -1) {
                // No semicolon in the line
                this._lines.push(trimmedLine);
            } else if (semicolonIndex === trimmedLine.length - 1) {
                // Single semicolon at the end of the line
                // If trimmedLine == ";", we must not push, to be backward compatible with the old code!
                if (trimmedLine.length > 1) {
                    this._lines.push(trimmedLine);
                }
            } else {
                // Semicolon in the middle of the line
                const split = line.split(";");
                // Parentheses are only counted in this line, so a kept semicolon always goes back right after the fragment it followed in the source.
                const scan: IShaderCodeScan = { parenthesisDepth: 0, blockCommentDepth: startBlockCommentDepth, lineCommentIndex: -1 };

                for (let index = 0; index < split.length; index++) {
                    let subLine = split[index];
                    this._scanCode(scan, subLine);

                    if (scan.lineCommentIndex !== -1) {
                        // The rest of the line is a comment: it goes in one piece, apart from the code before it
                        const code = subLine.substring(0, scan.lineCommentIndex).trim();
                        if (code) {
                            this._lines.push(code);
                        }
                        this._comments.add(this._lines.length);
                        this._lines.push([subLine.substring(scan.lineCommentIndex), ...split.slice(index + 1)].join(";").trim());
                        break;
                    }

                    subLine = subLine.trim();

                    if (!subLine) {
                        // An empty statement inside parentheses belongs to a for loop header, as in "for (;;)":
                        // keep its semicolon on the previous fragment of this line, or the header loses one.
                        if (scan.parenthesisDepth > 0 && index !== split.length - 1) {
                            this._lines[this._lines.length - 1] += ";";
                        }
                        continue;
                    }

                    this._lines.push(subLine + (index !== split.length - 1 ? ";" : ""));
                }
            }
        }
    }

    // Updates the parenthesis depth with a fragment of a line, skipping comments.
    private _scanCode(scan: IShaderCodeScan, code: string): void {
        for (let i = 0; i < code.length; i++) {
            const char = code[i];
            if (char === "/" && code[i + 1] === "*" && (scan.blockCommentDepth === 0 || this.nestedBlockComments)) {
                scan.blockCommentDepth++;
                i++;
            } else if (scan.blockCommentDepth > 0) {
                if (char === "*" && code[i + 1] === "/") {
                    scan.blockCommentDepth--;
                    i++;
                }
            } else if (char === "/" && code[i + 1] === "/") {
                scan.lineCommentIndex = i;
                return;
            } else if (char === "(") {
                scan.parenthesisDepth++;
            } else if (char === ")") {
                // A ")" closing a parenthesis opened on an earlier line ends that statement: start again from 0
                scan.parenthesisDepth = Math.max(0, scan.parenthesisDepth - 1);
            }
        }
    }
}
