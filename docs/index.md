---
title: Runtime Web
description: A self-hosted console for writing, deploying and running apps on 21 Cloud Functions Runtime.
hide:
  - navigation
  - toc
---

<div class="rt-hero" markdown>

# Runtime Web

<p class="rt-hero__lead">
Runtime Web is a self-hosted console for writing, deploying and running small apps on
<a href="https://github.com/21-ci/runtime">21 Cloud Functions Runtime</a>. Sign up, create an org and a project, write an app, watch its
logs, give it a route or a domain, and hand out a token to the people and services that need one.
Use the browser for day-to-day work, or the console's JSON API for automation.
</p>

[Get started](getting-started/install.md){ .md-button .md-button--primary }
[User guide](user-guide/index.md){ .md-button }
[API reference](reference/api.md){ .md-button }

</div>

## Get started

1. **Running your own console?** [Install it](getting-started/install.md), then
   [create the first admin account](getting-started/first-run.md).
2. **Invited to an existing console?** Sign in at the address your administrator gave you.
   You do not need to install a runtime on your computer.
3. [Open a project and deploy an App](user-guide/index.md#your-first-deployment).
4. Check the App's logs before connecting a domain or automating deployments.

## Where to go next

<div class="grid cards" markdown>

- **Install**

    Install the console as an App on a 21 Cloud Functions Runtime node with one script, or onto a node you already run.

    [:octicons-arrow-right-24: Install](getting-started/install.md)

- **Use the console**

    Orgs, projects, apps, the editor, logs, triggers, tokens, domains and members.

    [:octicons-arrow-right-24: User guide](user-guide/index.md)

- **Run an instance**

    The instance admin console, account recovery, backups, domains and upgrades.

    [:octicons-arrow-right-24: Admin guide](admin/index.md)

- **Fix a problem**

    Health checks, logs, and the common install and runtime failures with their fixes.

    [:octicons-arrow-right-24: Troubleshooting](troubleshooting.md)

- **Call the API**

    Every HTTP route the console exposes, with its auth rules and errors.

    [:octicons-arrow-right-24: HTTP API](reference/api.md)

- **Contribute**

    Dev setup, make targets, tests, coverage and how to add an endpoint or a page.

    [:octicons-arrow-right-24: Contributing](contributing/index.md)

</div>

## Concepts in one minute

- **Org**: the top-level group. Members belong to an org and have an org role.
- **Project**: a folder of apps inside an org. Members get access to a project through grants.
- **App**: a unit of your code. It has versions, a config (environment variables and secrets), triggers, logs and
  optionally custom domains.
- **Token**: a credential with explicit scopes that a person or a service uses to call the API.

## Status

Runtime Web is pre-1.0. The HTTP API and the configuration keys may change between minor versions. Breaking changes
are listed in the [changelog](https://github.com/21-ci/runtime-web/blob/main/CHANGELOG.md).
