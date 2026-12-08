import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import TypeScriptWorker from "monaco-editor/language/typescript/ts.worker.js?worker";

self.MonacoEnvironment = {
    getWorker(_workerId, label) {
        switch (label) {
            case "css":
            case "less":
            case "scss":
                return new CssWorker();
            case "handlebars":
            case "html":
            case "razor":
                return new HtmlWorker();
            case "json":
                return new JsonWorker();
            case "javascript":
            case "typescript":
                return new TypeScriptWorker();
            default:
                return new EditorWorker();
        }
    },
};
