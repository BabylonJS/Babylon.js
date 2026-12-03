# @babylonjs/npe-mcp-server

Model Context Protocol server for AI-driven Babylon.js Node Particle Editor authoring, validation, import, export, and snippet workflows.

## Registry Identity

- npm: [`@babylonjs/npe-mcp-server`](https://www.npmjs.com/package/@babylonjs/npe-mcp-server)
- MCP Registry: `com.babylonjs/npe`

## Run With npx

```sh
npx -y @babylonjs/npe-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-npe": {
            "command": "npx",
            "args": ["-y", "@babylonjs/npe-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-npe-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/npe-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/npe-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
