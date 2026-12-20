# User guide

Start with a project and one small App. You can deploy it yourself or ask the org's agent to help.
You do not need to manage cluster nodes to deploy an App.

## Your first deployment

1. Sign in and open your org. If you have not installed the console yet, start with
   [Install](../getting-started/install.md) and [First run](../getting-started/first-run.md).
2. Open or [create a project](projects.md), then [create an App](apps.md) from a template.
3. Open **Code** and edit the source. [Save a version, then deploy it](editor.md).
   Saving alone does not make the version live.
4. Open the App's address and check [Logs](logs.md). Confirm the response is what you expected.
5. Add [environment variables, triggers](apps.md) or a [custom domain](domains.md) when needed.
   For repeat deployments, [connect a repository](git.md).

## Find your way around the Stitch console

The console uses a shared sidebar and top bar. The sidebar changes with what you have open:

- **Org:** projects and their Apps, members, tokens, usage, audit log and org settings.
- **App:** a link back to all projects, followed by overview, deployments, logs, dependencies,
  settings and tools such as code, data and analytics. Environment variables, domains and triggers
  also have their own links. Git and branch controls belong to the App's settings.
- **Instance:** runtime connection, users, orgs, node, domains, backups, cache, alerts, audit and settings.
  Only instance admins see these links. These pages manage the whole console, not just the current org.

The top bar shows your location, search, the org's **Agent**, notices and your account menu.
Use search or `Cmd`/`Ctrl` + `K` to jump to a page. On a phone, open navigation with the menu button.
Account security is available at the bottom of the sidebar.

## Work with the agent

Org owners and admins can open **Agent** from the top bar. In its **Settings** tab, set your model
provider's base URL, model name and API key. The key is stored sealed and is never returned by the
console; leave its field empty to keep the saved key.

Start in **Manual** approval mode. Ask the agent to inspect the org, then read the arguments of
each proposed change before choosing **Approve** or **Reject**. In **Auto** mode, actions run without
waiting for approval. Use it only when you intend to give the agent that authority.

The agent is scoped to the org and uses the console's permission checks. It is not a replacement
for instance administration. Check the resulting App, deployment and logs rather than relying only
on the agent's reply. Messages go to the configured model provider, so do not paste secrets into chat.

## Guides

| Page | Covers |
|---|---|
| [Orgs](orgs.md) | Creating an org, its roles, and what an owner can do |
| [Projects](projects.md) | Projects inside an org, and environments |
| [Apps](apps.md) | Creating an app from a template, versions, settings and deletion |
| [Editor](editor.md) | Editing app code in the browser, saving, and type checking |
| [Logs](logs.md) | The live log stream and the level filter |
| [Triggers](triggers.md) | HTTP routes, schedules, and the queue with its dead-letter queue |
| [Git deploys](git.md) | Deploying on push, branch rules and previews |
| [Branches, data and alerts](branches-and-data.md) | Branches and switches, previews, the data browser, bundles and alerts |
| [Tokens and keys](tokens.md) | The default key, custom tokens and their scopes |
| [Domains](domains.md) | Attaching a custom domain and verifying it |
| [Members](members.md) | Inviting people and giving them access to projects |
| [Two-factor auth and OAuth](two-factor-and-oauth.md) | Protecting your account, and signing in with GitHub, Google or OIDC |

Words used on these pages:

- **App**: a unit of your code, deployed to the runtime. The console says *app* everywhere.
- **Environment**: a label on an app, such as `production` or `staging`. Its name is part of the app's identity.
- **Version**: one saved build of an app's code. One version is live at a time.
