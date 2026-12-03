export { Foo /* alias comment */ as CommentedFoo } from "./foo.js";
export { Foo /* } */ as BraceCommentedFoo } from "./foo.js";
import { "Foo" as QuotedFoo /* alias */ } from "./foo.js";
export { QuotedFoo };
