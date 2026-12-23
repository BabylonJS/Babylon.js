# Babylon.js MCP Servers

`@babylonjs/mcp-servers` packages the Babylon.js Model Context Protocol servers as executable Node.js binaries. MCP-compatible clients can use these servers to create, edit, validate, import, export, and live-sync Babylon.js authoring graphs.

## Included Servers

Each server is available through this aggregate package and as a standalone npm package.

| Server                   | Standalone npm package                                                                                     | MCP Registry name                        | Dispatcher      | Aggregate binary                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------- | ------------------------------------ |
| Node Material Editor     | [`@babylonjs/nme-mcp-server`](https://www.npmjs.com/package/@babylonjs/nme-mcp-server)                     | `com.babylonjs/nme`           | `nme`           | `babylonjs-nme-mcp-server`           |
| Node Geometry Editor     | [`@babylonjs/nge-mcp-server`](https://www.npmjs.com/package/@babylonjs/nge-mcp-server)                     | `com.babylonjs/nge`           | `nge`           | `babylonjs-nge-mcp-server`           |
| Node Render Graph Editor | [`@babylonjs/nrge-mcp-server`](https://www.npmjs.com/package/@babylonjs/nrge-mcp-server)                   | `com.babylonjs/nrge`          | `nrge`          | `babylonjs-nrge-mcp-server`          |
| Node Particle Editor     | [`@babylonjs/npe-mcp-server`](https://www.npmjs.com/package/@babylonjs/npe-mcp-server)                     | `com.babylonjs/npe`           | `npe`           | `babylonjs-npe-mcp-server`           |
| GUI Editor               | [`@babylonjs/gui-mcp-server`](https://www.npmjs.com/package/@babylonjs/gui-mcp-server)                     | `com.babylonjs/gui`           | `gui`           | `babylonjs-gui-mcp-server`           |
| Flow Graph Editor        | [`@babylonjs/flow-graph-mcp-server`](https://www.npmjs.com/package/@babylonjs/flow-graph-mcp-server)       | `com.babylonjs/flow-graph`    | `flow-graph`    | `babylonjs-flow-graph-mcp-server`    |
| Smart Filters Editor     | [`@babylonjs/smart-filters-mcp-server`](https://www.npmjs.com/package/@babylonjs/smart-filters-mcp-server) | `com.babylonjs/smart-filters` | `smart-filters` | `babylonjs-smart-filters-mcp-server` |

## Run With npx

Use the dispatcher when you want a compact command:

```sh
npx -y @babylonjs/mcp-servers nme
```

Use direct binaries when your MCP client expects a command name:

```sh
npx -y -p @babylonjs/mcp-servers babylonjs-nme-mcp-server
```

## MCP Client Configuration

Most MCP clients accept a command plus arguments. This example starts the Node Material Editor MCP server through the dispatcher:

```json
{
    "mcpServers": {
        "babylonjs-node-material": {
            "command": "npx",
            "args": ["-y", "@babylonjs/mcp-servers", "nme"]
        }
    }
}
```

This equivalent form uses the direct binary:

```json
{
    "mcpServers": {
        "babylonjs-node-material": {
            "command": "npx",
            "args": ["-y", "-p", "@babylonjs/mcp-servers", "babylonjs-nme-mcp-server"]
        }
    }
}
```

## Live Editor Sessions

The graph MCP servers can start a local editor session server and return a session URL. Paste that URL into the matching Babylon.js editor's MCP session panel to see live updates from the MCP server and to push editor changes back to the MCP server.

The local editor session server binds to `127.0.0.1` by default. It stops when the MCP process exits, when the `stop_session_server` MCP tool is called, or after 15 minutes without MCP/editor activity.

## Local Development

From the Babylon.js repository, build the package with:

```sh
npm run build -w @babylonjs/mcp-servers
```

The build uses Nx to compile the private MCP server workspaces before copying their bundled `dist/index.js` outputs into this package's `dist/` directory. Shared prerequisites are built once per task graph, so packaging does not clean outputs that another editor build may still be using.
