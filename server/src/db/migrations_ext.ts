// Migrations of features that live outside schema.ts. Each runs once, tracked by name in schema_ext, after the
// numbered migrations (migrate.ts). Statements must be idempotent DDL, so a concurrent first run is harmless.

export interface ExtMigration {
  name: string;
  statements: readonly string[];
}

export const extMigrations: readonly ExtMigration[] = [
  {
    name: "mcp_connections_v1",
    statements: [
      // `secrets` is one sealed JSON envelope (base64url, AES-GCM, AAD "mcp.secrets:<id>"): bearer token,
      // OAuth client secret, access and refresh tokens. Nothing in it is ever returned by the API.
      `CREATE TABLE IF NOT EXISTS mcp_connections (
        id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        auth TEXT NOT NULL CHECK (auth IN ('none', 'bearer', 'oauth')),
        secrets TEXT,
        client_id TEXT,
        scope TEXT,
        issuer TEXT,
        authorization_endpoint TEXT,
        token_endpoint TEXT,
        expires_at INTEGER,
        status TEXT NOT NULL,
        last_error TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE (org_id, name)
      )`,
    ],
  },
];
