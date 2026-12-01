import { languages } from "monaco-editor/editor/editor.api";

/** Monaco registers WGSL via editor.main, but does not ship a GLSL language. */
export function RegisterGlsl(): void {
    if (languages.getLanguages().some(({ id }) => id === "glsl")) {
        return;
    }

    languages.register({ id: "glsl", extensions: [".glsl"], aliases: ["GLSL"] });
    languages.setMonarchTokensProvider("glsl", {
        tokenizer: {
            root: [
                [/#[ \t]*\w+/, "meta"],
                [/\/\/.*$/, "comment"],
                [/\/\*/, "comment", "@comment"],
                [/\b(?:uniform|attribute|varying|layout|in|out|inout|const|struct|precision|lowp|mediump|highp|if|else|for|while|return|discard)\b/, "keyword"],
                [/\b(?:void|bool|int|uint|float|double|[biu]?vec[234]|mat[234](?:x[234])?|[iu]?sampler\w*)\b/, "type"],
                [/\b(?:true|false)\b/, "constant"],
                [/\b\d+(?:\.\d*)?(?:[eE][+-]?\d+)?[uUfF]?\b/, "number"],
                [/[A-Za-z_]\w*/, "identifier"],
            ],
            comment: [
                [/\*\//, "comment", "@pop"],
                [/[^*]+|\*/, "comment"],
            ],
        },
    });
    languages.setLanguageConfiguration("glsl", { comments: { lineComment: "//", blockComment: ["/*", "*/"] } });
}
