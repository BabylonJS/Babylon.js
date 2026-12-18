# @babylonjs/flow-graph-mcp-server

Model Context Protocol server for AI-driven Babylon.js Flow Graph authoring, validation, import, and export workflows.

## Registry Identity

- npm: [`@babylonjs/flow-graph-mcp-server`](https://www.npmjs.com/package/@babylonjs/flow-graph-mcp-server)
- MCP Registry: `com.babylonjs/flow-graph`

## Run With npx

```sh
npx -y @babylonjs/flow-graph-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-flow-graph": {
            "command": "npx",
            "args": ["-y", "@babylonjs/flow-graph-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-flow-graph-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/flow-graph-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/flow-graph-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
