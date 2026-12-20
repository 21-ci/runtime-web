---
title: Admin guide
description: Run a Runtime Web instance day to day: the instance admin console, account recovery and where the operations pages are.
---

# Admin guide

This guide is for the person who runs an instance. It covers the instance admin console and account recovery. For the
node, domains, backups and upgrades, see [Operations](operations.md). Settings are listed in
[Configuration](../reference/configuration.md).

Setting up a new instance comes first: [Install](../getting-started/install.md), then
[First run](../getting-started/first-run.md).

## Instance admin console

Instance admins see an **Instance** group in the sidebar. Its pages manage the whole installation,
outside any one org. The console keeps a link back to your last org's projects.

| Page | Use it to |
|---|---|
| Users | Find users, disable or enable accounts, and manage their access |
| Orgs | Find orgs and see their members, plans and usage |
| Runtime | Check or change the runtime connection |
| Node | See the runtime node's status and its scheduler |
| Backups | Manage instance backups |
| Alerts | Review instance alerts |
| Cache | See the runtime's artifact cache |
| Domains | See every custom domain on the instance and its verification state |
| Settings | Instance policy, for example whether two-factor auth is required and which sign-in providers are enabled, and the check for new releases |
| Audit | Search the instance-wide audit log |

Admin actions that change state are written to the audit log. Review it on a schedule.

## Cluster controls

Open **Instance → Settings → Cluster**. These controls require a runtime with cluster API support;
they do not install machines or configure their network for you.

For a standalone node, choose **Create cluster** to make it the first member, or **Join cluster**
to join an existing one. Enter an advertise address reachable by the other nodes: an IP or hostname
with an optional port, without `https://` or a path.

To add another node:

1. On an existing cluster member, choose **Add node** and select its role and token lifetime.
2. Copy the join token immediately. It is shown once; treat it as a secret.
3. On the new node's console, choose **Join cluster**, paste the token and set its advertise address.
   The optional cluster address can be left empty to use addresses carried in the token.
4. Check the node list and events. A successful join request starts joining; it does not mean the
   node has already caught up.

The cluster view shows the leader, term, voters, quorum and each node's state, lag and load.
Use node controls to adjust placement settings, drain or undrain a node, or transfer leadership.
Read confirmation dialogs before removing a node or leaving the cluster.

**Force promote is a recovery action, not a normal leader switch.** Writes accepted by the old leader
but not replicated can be lost. Prefer **Make leader** for a planned transfer.

Cluster settings control automatic failover, automatic failback, heartbeat timing and a public
health endpoint. Enabling the heartbeat exposes the URL shown in the console for load balancers
or DNS failover. It does not configure either service automatically.

## GitHub App setup

Open **Instance → Settings → GitHub App**. This integration lets orgs select repositories through
a GitHub App installation instead of sharing personal repository tokens. It is separate from
GitHub sign-in.

Enter the GitHub App ID, slug, RSA private key and webhook secret. Also configure its client ID
and client secret for the authorization flow. In GitHub, use the console's public address and
`/api/github/setup` as the setup callback path, including any console base path.
The connection flow checks that the signed-in GitHub user can access the installation.

Private keys and secrets are write-only. A saved indicator means the value exists; an empty field
keeps it. Do not paste these values into tickets or chat.

After saving, an org owner or admin connects an installation from an App's Git repository form.
GitHub returns to the org's general settings after connection; reopen the App to select a repository.
See [Git deploys](../user-guide/git.md#use-a-github-app-installation) for the repository workflow.

## Telegram notifications

Open **Instance → Settings → Telegram**:

1. Create a bot with Telegram's BotFather and add it to the chat that should receive notifications.
2. Enter the bot token and target chat ID. Give the bot permission to send messages there.
3. Select security, update and load notifications as needed. Set CPU and memory thresholds,
   the duration before a load alert and the cooldown between alerts.
4. **Save**, then choose **Test**. The test uses saved settings, not unsaved form values.
   Confirm that the message arrives in the intended chat.

The token is write-only; leaving it empty preserves the saved token. This is one instance-level
destination, not a separate Telegram chat per org.

For automation, `POST /api/orgs/{org}/notify/telegram` accepts `{"text":"Deployment complete"}`.
It requires an org bearer token with the `notify` scope; a browser session alone is not accepted.
Text must be non-empty and no longer than 1000 characters. Keep the token in your automation's
secret store. See the [API reference](../reference/api.md) for request authentication.

## Account recovery

When someone loses their authenticator and their recovery codes, an instance admin can remove their second factor from
**Instance → Users**, which calls `DELETE /api/admin/users/{id}/totp`. An admin can also reset a password, which forces
a change at the next sign-in. Both actions are audited.

## Where to next

- [Operations](operations.md): the runtime node, custom domains and TLS, backups and keys, upgrades, and the security checklist
- [Security model](../security-model.md): what is protected and what is not
- [Branding](branding.md): white-label branding for the console
- [Languages](languages.md): interface languages
