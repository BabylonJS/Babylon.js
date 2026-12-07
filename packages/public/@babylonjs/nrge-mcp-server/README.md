# @babylonjs/nrge-mcp-server

Model Context Protocol server for AI-driven Babylon.js Node Render Graph Editor authoring, validation, import, export, and snippet workflows.

## Registry Identity

- npm: [`@babylonjs/nrge-mcp-server`](https://www.npmjs.com/package/@babylonjs/nrge-mcp-server)
- MCP Registry: `com.babylonjs/nrge`

## Run With npx

```sh
npx -y @babylonjs/nrge-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-nrge": {
            "command": "npx",
            "args": ["-y", "@babylonjs/nrge-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-nrge-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/nrge-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/nrge-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
