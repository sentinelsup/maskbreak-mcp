# Maskbreak MCP server

Use the read-only `service_status` tool to check Maskbreak API health and uptime.
It takes no arguments and needs no credentials. For visitor checks, use the
[website integration](https://docs.maskbreak.com/start).

## Upgrading from an older version

Versions 0.1.0 and 0.1.1 default to the former `sntlhq.com` domain.
Upgrade to 0.2.2 or newer and check any custom base URL.

Version 0.2.0 removed the retired `lookup_ip` tool. Remove any saved API keys
from the MCP configuration. Restart the client and refresh its tool list.
It should list only `service_status`. Ask the client to run it with `{}`
and check the returned `status` and `services` fields.

## Setup

### Hosted

Connect a Streamable HTTP client to `https://maskbreak.com/mcp`. Remove any
saved Authorization header. Service status is public.

### Local

With Node.js 18 or later, configure a stdio client to run the
[npm package](https://www.npmjs.com/package/@sentinelsup/mcp).

```json
{
  "mcpServers": {
    "maskbreak": {
      "command": "npx",
      "args": ["-y", "@sentinelsup/mcp@0.2.3"]
    }
  }
}
```

For Claude Code, run the following command.

```bash
claude mcp add maskbreak -- npx -y @sentinelsup/mcp@0.2.3
```

## Failures and local checks

Since 0.2.3, the tool checks the overall status and each entry in the
`services` object. A degraded, down or unknown service is a valid result.
Missing services, invalid states, HTTP failures, redirects, invalid JSON
and timeouts return an MCP tool result
with `isError: true`. From 0.2.2, the client only asks the configured API host
for status. Set the final base URL if you use a custom host. The five-second
timeout covers both headers and response body.

The local server accepts `SENTINEL_BASE_URL` to override the default
`https://maskbreak.com` for testing. Tests use a real stdio client with
loopback HTTP fixtures.

```bash
npm ci --ignore-scripts
npm test
npm pack --dry-run --ignore-scripts
```

[API docs](https://maskbreak.com/api) · [Status](https://maskbreak.com/status)

MIT © Sentinel Edge Networks LTD
