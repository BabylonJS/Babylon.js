/** @internal */
export class ShaderCodeCursor {
    private _lines: string[] = [];
    // What is read of a line that has comments: the line without them
    private _codes = new Map<number, string>();
    /** Block comments nest in WGSL, not in GLSL. To be set before the lines */
    nestedBlockComments = false;
    lineIndex: number;

    get currentLine(): string {
        return this._lines[this.lineIndex];
    }

    /** What is read of the current line: its code, each comment in it as a space. Empty if the line is all comment */
    get currentCode(): string {
        return this._codes.get(this.lineIndex) ?? this._lines[this.lineIndex];
    }

    get canRead(): boolean {
        return this.lineIndex < this._lines.length - 1;
    }

    set lines(value: string[]) {
        this._lines.length = 0;
        this._codes.clear();
        let blockCommentDepth = 0;
        // The line goes on the directive before it, which ended in a backslash
        let continued = false;

        for (const line of value) {
            // Skip empty lines
            if (!line || line === "\r") {
                continued = false;
                continue;
            }

            // Block comments can span lines, so track them across every line
            const startsInBlockComment = blockCommentDepth > 0;
            const hasComment = startsInBlockComment || line.includes("//") || line.includes("/*");
            const inComment: boolean[] = [];
            if (hasComment) {
                blockCommentDepth = this._scanComments(line, blockCommentDepth, inComment);
            }

            // A line break ends a macro, so a directive and the lines it goes on to are not split. Nor is a line comment
            const isDirective = !startsInBlockComment && line[0] === "#";
            if (continued || isDirective || (!startsInBlockComment && line.trim().startsWith("//"))) {
                const text = continued ? line.trim() : line;
                if (text) {
                    // a directive or a line comment is read as before, what goes on a directive out of its comments
                    this._pushLine(text, continued && hasComment ? ShaderCodeCursor._Code(line, inComment, 0, line.length).trim() : text);
                }
                continued = (continued || isDirective) && line.trimEnd().endsWith("\\");
                continue;
            }

            // Most lines hold no comment and a single statement
            if (!hasComment) {
                const statement = line.trim();
                const semicolonIndex = statement.indexOf(";");
                if (semicolonIndex === -1 || semicolonIndex === statement.length - 1) {
                    if (statement && statement !== ";") {
                        this._pushLine(statement, statement);
                    }
                    continue;
                }
            }

            this._pushStatements(line, inComment);
        }
    }

    // Splits a line after each semicolon of its code. A comment before or after a statement goes apart from it; one inside it stays, and is not read
    private _pushStatements(line: string, inComment: boolean[]): void {
        // Parentheses are only counted in this line, so a kept semicolon always goes back on a statement of it
        let parenthesisDepth = 0;
        let lastStatement = -1;
        let start = 0;

        for (let end = 0; end <= line.length; end++) {
            const char = end === line.length ? "" : line[end];
            if (char !== "" && (inComment[end] || char !== ";")) {
                if (!inComment[end]) {
                    parenthesisDepth = char === "(" ? parenthesisDepth + 1 : char === ")" ? Math.max(0, parenthesisDepth - 1) : parenthesisDepth;
                }
                continue;
            }

            let first = start;
            while (first < end && (inComment[first] || line[first].trim() === "")) {
                first++;
            }
            let last = end;
            while (last > first && (inComment[last - 1] || line[last - 1].trim() === "")) {
                last--;
            }

            if (first < last) {
                this._pushComment(line.substring(start, first));
                lastStatement = this._lines.length;
                this._pushLine(line.substring(first, last) + char, ShaderCodeCursor._Code(line, inComment, first, last) + char);
                this._pushComment(line.substring(last, end));
                start = end + 1;
                continue;
            }

            const text = line.substring(start, end).trim();
            if (char === ";" && text) {
                // An empty statement after a comment keeps its semicolon, as in "if (x) /* nothing */;"
                lastStatement = this._lines.length;
                this._pushLine(text + char, char);
            } else {
                if (char === ";" && parenthesisDepth > 0 && lastStatement !== -1) {
                    // An empty statement inside parentheses belongs to a for loop header, as in "for (;;)": keep its semicolon, or the header loses one
                    this._lines[lastStatement] += char;
                    const code = this._codes.get(lastStatement);
                    if (code !== undefined) {
                        this._codes.set(lastStatement, code + char);
                    }
                }
                this._pushComment(text);
            }

            start = end + 1;
        }
    }

    private _pushLine(line: string, code: string): void {
        if (code !== line) {
            this._codes.set(this._lines.length, code);
        }
        this._lines.push(line);
    }

    private _pushComment(text: string): void {
        text = text.trim();
        if (text) {
            this._pushLine(text, "");
        }
    }

    // The text of a line from "from" to "to", each comment in it as a space
    private static _Code(line: string, inComment: boolean[], from: number, to: number): string {
        let code = "";
        for (let i = from; i < to; i++) {
            code += !inComment[i] ? line[i] : i === from || !inComment[i - 1] ? " " : "";
        }
        return code;
    }

    // Tells which characters of a line are in a comment, from the depth of block comments it starts at. Returns the one it ends at
    private _scanComments(line: string, blockCommentDepth: number, inComment: boolean[]): number {
        for (let i = 0; i < line.length; i++) {
            const pair = line.substring(i, i + 2);
            if (pair === "/*" && (blockCommentDepth === 0 || this.nestedBlockComments)) {
                blockCommentDepth++;
                inComment[i] = inComment[++i] = true;
            } else if (blockCommentDepth > 0) {
                inComment[i] = true;
                if (pair === "*/") {
                    blockCommentDepth--;
                    inComment[++i] = true;
                }
            } else if (pair === "//") {
                inComment.length = line.length;
                inComment.fill(true, i);
                break;
            } else {
                inComment[i] = false;
            }
        }
        return blockCommentDepth;
    }
}
