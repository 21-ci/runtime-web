# MCP server

AI assistants can manage an org through the console's MCP endpoint (Model Context Protocol, Streamable HTTP):

```text
POST https://<console host>/mcp
```

Auth is an org [custom token](tokens.md) sent as `Authorization: Bearer <token>`. The token's scopes and projects limit
every tool, exactly as they limit the console API. A token limited to environments is refused. Failed tokens are
rate limited per client IP (30 per 15 minutes, then `429`). Without a token the answer is `401`.

## Tools

`list_projects`, `get_project`, `create_project`, `update_project`, `list_apps`, `get_app`, `create_app`, `update_app`,
`list_env_vars` (names only), `list_domains`, `add_domain`, `remove_domain`, `trigger_deploy`, `list_deployments`,
`get_logs`, `get_git_link`, `link_git`, `update_git_link`, `unlink_git`, `get_migrations`.

Deleting and writing secret values are not offered.

## Client config

Claude Code:

```bash
claude mcp add --transport http 21cloud https://fsn1-1.env.uz/mcp --header "Authorization: Bearer $CONSOLE_TOKEN"
```

`.mcp.json`:

```json
{ "mcpServers": { "21cloud": { "type": "http", "url": "https://fsn1-1.env.uz/mcp",
  "headers": { "Authorization": "Bearer ${CONSOLE_TOKEN}" } } } }
```
