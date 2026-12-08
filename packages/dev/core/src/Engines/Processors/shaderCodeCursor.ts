/** @internal */
export class ShaderCodeCursor {
    private _lines: string[] = [];
    private _comments = new Set<number>();
    private _directives = new Set<number>();
    /** Block comments nest in WGSL, not in GLSL. To be set before the lines */
    nestedBlockComments = false;
    lineIndex: number;

    get currentLine(): string {
        return this._lines[this.lineIndex];
    }

    /** The current line is all comment: text to write out, not to read */
    get currentLineIsComment(): boolean {
        return this._comments.has(this.lineIndex);
    }

    /** The current line has a "#" out of its comments */
    get currentLineMayBeDirective(): boolean {
        return this._directives.has(this.lineIndex);
    }

    get canRead(): boolean {
        return this.lineIndex < this._lines.length - 1;
    }

    set lines(value: string[]) {
        this._lines.length = 0;
        this._comments.clear();
        this._directives.clear();
        let blockCommentDepth = 0;

        for (const line of value) {
            // Skip empty lines
            if (!line || line === "\r") {
                continue;
            }

            // Block comments can span lines, so track them across every line
            const startsInBlockComment = blockCommentDepth > 0;
            const hasComment = startsInBlockComment || line.includes("//") || line.includes("/*");
            const inComment: boolean[] = [];
            if (hasComment) {
                blockCommentDepth = this._scanComments(line, blockCommentDepth, inComment);
            }

            // Prevent removing line break in macros, and do not split single line comments
            if (!startsInBlockComment && (line[0] === "#" || line.trim().startsWith("//"))) {
                this._pushLine(line, line);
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

    // Splits a line after each semicolon of its code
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

            // What is only comment around the statement goes apart from it
            let first = start;
            while (first < end && (inComment[first] || line[first].trim() === "")) {
                first++;
            }
            let last = end;
            while (last > first && (inComment[last - 1] || line[last - 1].trim() === "")) {
                last--;
            }

            this._pushComment(line.substring(start, first));
            if (first < last) {
                let code = "";
                for (let i = first; i < last; i++) {
                    code += inComment[i] ? "" : line[i];
                }
                lastStatement = this._lines.length;
                this._pushLine(line.substring(first, last) + char, code);
            } else if (char === ";" && parenthesisDepth > 0 && lastStatement !== -1) {
                // An empty statement inside parentheses belongs to a for loop header, as in "for (;;)": keep its semicolon, or the header loses one
                this._lines[lastStatement] += ";";
            }
            this._pushComment(line.substring(last, end));

            start = end + 1;
        }
    }

    private _pushLine(line: string, code: string): void {
        if (code.includes("#")) {
            this._directives.add(this._lines.length);
        }
        this._lines.push(line);
    }

    private _pushComment(text: string): void {
        text = text.trim();
        if (text) {
            this._comments.add(this._lines.length);
            this._lines.push(text);
        }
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
