/** @internal */
export class ShaderCodeCursor {
    private _lines: string[] = [];
    // What is read of a line that has comments: the line without them
    private _codes = new Map<number, string>();
    // The lines that go on, on the same line of the source, with the next one
    private _goesOn = new Set<number>();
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

    /** The current line goes on with the next one on the same line of the source: a piece of a line a directive goes on to */
    get currentLineGoesOn(): boolean {
        return this._goesOn.has(this.lineIndex);
    }

    get canRead(): boolean {
        return this.lineIndex < this._lines.length - 1;
    }

    set lines(value: string[]) {
        this._lines.length = 0;
        this._codes.clear();
        this._goesOn.clear();
        let blockCommentDepth = 0;
        // The line goes on the directive before it, which ended in a backslash or inside a block comment
        let continued = false;

        for (const line of value) {
            // Skip empty lines
            if (!line || line === "\r") {
                continued = continued && blockCommentDepth > 0;
                continue;
            }

            // Block comments can span lines, so track them across every line
            const startsInBlockComment = blockCommentDepth > 0;
            const hasComment = startsInBlockComment || line.includes("//") || line.includes("/*");
            const inComment: boolean[] = [];
            if (hasComment) {
                blockCommentDepth = this._scanComments(line, blockCommentDepth, inComment);
            }

            const trimmed = line.trim();

            // A line break ends a macro: a line a directive goes on to is read as any line, a statement at a time, but its pieces go on with
            // each other on its line
            if (continued) {
                const first = this._lines.length;
                this._pushStatements(line, inComment, true);
                for (let index = first; index < this._lines.length - 1; index++) {
                    this._goesOn.add(index);
                }
                continued = blockCommentDepth > 0 || trimmed.endsWith("\\");
                continue;
            }

            // A directive, indented or not, and a line comment are read whole, as before
            const isDirective = !startsInBlockComment && trimmed[0] === "#";
            if (isDirective || (!startsInBlockComment && trimmed.startsWith("//"))) {
                const text = isDirective && line[0] !== "#" ? trimmed : line;
                continued = isDirective && (blockCommentDepth > 0 || trimmed.endsWith("\\"));
                if (!isDirective || !hasComment) {
                    this._pushLine(text, text);
                    continue;
                }

                // a directive is written out whole and read without its comments: a "#else" in its comment is no directive
                const from = line.indexOf(text);
                const to = from + text.length;
                let last = to;
                while (inComment[last - 1] || line[last - 1].trim() === "") {
                    last--;
                }
                const code = ShaderCodeCursor._Code(line, inComment, from, last);
                const comment = line.substring(last, to);
                if (continued && comment.trim()) {
                    // A comment that goes on to the next line goes apart, on the same line: a directive that is rewritten, or not written, would take
                    // its start away
                    this._goesOn.add(this._lines.length);
                    this._pushLine(line.substring(from, last), code);
                    this._pushComment(comment);
                } else {
                    this._pushLine(text, code);
                }
                continue;
            }

            // Most lines hold no comment and a single statement
            if (!hasComment) {
                const semicolonIndex = trimmed.indexOf(";");
                if (semicolonIndex === -1 || semicolonIndex === trimmed.length - 1) {
                    if (trimmed && trimmed !== ";") {
                        this._pushLine(trimmed, trimmed);
                    }
                    continue;
                }
            }

            this._pushStatements(line, inComment);
        }
    }

    // Splits a line after each semicolon of its code. A comment before or after a statement goes apart from it; one inside it stays, and is not read.
    // keepEmpty: a line a macro goes on to keeps its empty statements, or a backslash before one would pull the next line into the macro
    private _pushStatements(line: string, inComment: boolean[], keepEmpty = false): void {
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
                } else if (char === ";" && keepEmpty) {
                    lastStatement = this._lines.length;
                    this._pushLine(char, char);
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
