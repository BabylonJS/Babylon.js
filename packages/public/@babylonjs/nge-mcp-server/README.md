# @babylonjs/nge-mcp-server

Model Context Protocol server for AI-driven Babylon.js Node Geometry Editor authoring, validation, import, export, and snippet workflows.

## Registry Identity

- npm: [`@babylonjs/nge-mcp-server`](https://www.npmjs.com/package/@babylonjs/nge-mcp-server)
- MCP Registry: `com.babylonjs/nge`

## Run With npx

```sh
npx -y @babylonjs/nge-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-nge": {
            "command": "npx",
            "args": ["-y", "@babylonjs/nge-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-nge-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/nge-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/nge-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
