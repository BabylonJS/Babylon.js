# @babylonjs/smart-filters-mcp-server

Model Context Protocol server for AI-driven Babylon.js Smart Filters graph authoring, validation, import, and export workflows.

## Registry Identity

- npm: [`@babylonjs/smart-filters-mcp-server`](https://www.npmjs.com/package/@babylonjs/smart-filters-mcp-server)
- MCP Registry: `com.babylonjs/smart-filters`

## Run With npx

```sh
npx -y @babylonjs/smart-filters-mcp-server
```

## MCP Client Configuration

```json
{
    "mcpServers": {
        "babylonjs-smart-filters": {
            "command": "npx",
            "args": ["-y", "@babylonjs/smart-filters-mcp-server"]
        }
    }
}
```

The server communicates over standard input and output. The package installs the `babylonjs-smart-filters-mcp` executable.

The aggregate [`@babylonjs/mcp-servers`](https://www.npmjs.com/package/@babylonjs/mcp-servers) package remains available and includes this server.

## Local Development

```sh
npm run build -w @babylonjs/mcp-servers
npm run build -w @babylonjs/smart-filters-mcp-server
```

The aggregate `@babylonjs/mcp-servers` build compiles `@tools/smart-filters-mcp-server`; this package's build copies that bundled executable. Nx builds the aggregate first (`npm run build:es6:tools`).
