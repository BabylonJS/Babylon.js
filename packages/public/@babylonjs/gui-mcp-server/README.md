# @babylonjs/gui-mcp-server

Model Context Protocol server for AI-driven Babylon.js GUI authoring, layout, validation, import, export, and snippet workflows.

## Registry Identity

- npm: [`@babylonjs/gui-mcp-server`](https://www.npmjs.com/package/@babylonjs/gui-mcp-server)
- MCP Registry: `com.babylonjs/gui`

## Run With npx

```sh
npx -y @babylonjs/gui-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-gui": {
            "command": "npx",
            "args": ["-y", "@babylonjs/gui-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-gui-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/gui-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/gui-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
