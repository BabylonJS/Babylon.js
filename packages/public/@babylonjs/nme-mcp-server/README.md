# @babylonjs/nme-mcp-server

Model Context Protocol server for AI-driven Babylon.js Node Material Editor authoring, validation, import, export, snippet, and live-session workflows.

## Registry Identity

- npm: [`@babylonjs/nme-mcp-server`](https://www.npmjs.com/package/@babylonjs/nme-mcp-server)
- MCP Registry: `com.babylonjs/nme`

## Run With npx

```sh
npx -y @babylonjs/nme-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-nme": {
            "command": "npx",
            "args": ["-y", "@babylonjs/nme-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-nme-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/nme-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/nme-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
