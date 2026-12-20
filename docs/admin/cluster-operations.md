---
title: Cluster operations
description: Inspect App scheduling, safely change allowlisted ingress membership, and plan fenced migration and rollback.
---

# Cluster operations

Use the instance admin cluster views to inspect node and ingress state. App owners should use their App's performance view rather than an operator endpoint. Public routing, App placement and data recovery are separate operations: changing one does not prove the others succeeded.

## Scheduling and pressure

![Separate paths: request admission queues or executes work; migration control preflights the destination before draining and fencing ownership.](assets/cluster-flow.svg)

This is an explanatory diagram, not a live monitor. All labels remain visible without animation; animation stops automatically and is disabled for reduced motion.

Read ready capacity, desired target, queued and running work together with the decision reason. A target is not a readiness count, and a larger queue is not by itself permission to move an App. Automatic balancing requires explicit `RT_AUTO_BALANCE=1` on the runtime. Enable it only after checking eligible destinations, data-domain limitations and rollback procedures. It does not guarantee a latency target or uninterrupted operation.

### Authenticated performance routes

| Audience | Console API | Runtime API |
|---|---|---|
| Instance operator | `GET /api/admin/cluster/performance` | `GET /v1/cluster/performance` |
| Authorized App reader | `GET /api/orgs/{org}/apps/{app}/performance` | `GET /v1/services/{id}/performance` |

The authenticated ID-based equivalent is `GET /api/apps/{id}/performance`. The org route uses the existing org and App access checks; the ID route must resolve and authorize the owning App too. Neither route grants operator access. App responses contain only the caller's authorized App and redact cluster pressure.

The wire format retains the runtime field names (`service_id` identifies an App):

```json
{
  "pressure": "redacted",
  "services": [{"service_id": "<app-id>", "ready": 1, "target": 2, "queued": 3, "running": 1, "reason": "<reason>"}],
  "history": [{"at_ms": 1700000000000, "reason": "<reason>"}]
}
```

Counts are numbers; IDs, pressure and reasons are strings; `at_ms` is milliseconds. Values above are illustrative. Operator responses may include cluster pressure and multiple Apps. Do not expose that response through an App-scoped view or treat diagnostic history as a complete audit log.

## Verified SSH installation

Use the runtime's `packaging/install.sh` from the intended verified release, not Runtime Web's host installer. Cluster installation uses the following command contract, with repeatable `--node IP` arguments:

```sh
sh install.sh --cluster \
  --node 10.20.0.10 --node 10.20.0.11 \
  --haproxy 10.20.0.20 \
  --ssh-key /secure/cluster_ed25519 \
  --non-interactive
```

Replace these example addresses with your hosts' bare **RFC1918 IPv4** addresses; public IPs, hostnames and IPv6 are not accepted by this installer. `--haproxy IP` selects a separate proxy host; `--ssh-key path` selects a local private key. Verify SSH fingerprints independently and provision trusted host entries before non-interactive installation. Do not disable host-key verification or copy private keys into support output. Release verification failures must stop installation, not trigger an unsigned fallback. `--non-interactive` is not an authorization to skip verification.

Inspect the result for each host, then check node readiness and real HTTP/TLS traffic before switching production traffic. SSH reachability does not establish App readiness. Follow [Operations](operations.md) for existing backup, certificate and upgrade procedures.

### Host prerequisites and activation limits

Prepare Linux/systemd hosts with OpenSSL, curl and tar and preauthorized **root SSH** using verified `known_hosts`. The HAProxy host also needs a compiler, make, pkg-config and OpenSSL/zlib development headers. Provision the invoking host's SSH identity and installer-required tools before running; the installer does not establish initial SSH authorization.

The installer verifies signed runtime releases, installs pinned HAProxy Community and Data Plane API artifacts, creates dedicated cluster services and reads actual string node IDs after joining. The first node alone owns ingress writes; other nodes receive `targets:[]`. There is **no automatic ingress-controller failover**. Promotion must fence the previous writer and transfer its adjacent ownership state before enabling another writer.

Backends begin empty and ingress reconciliation populates them. Installer completion reports public HTTP active, not independently verified production readiness; inspect target generations and probe traffic. HTTPS needs separate operator certificate enrollment; HTTP redirects are disabled. DPA management is private native mTLS on port 5556. Issued mTLS leaf certificates expire after 365 days: rerun the exact topology at least every 11 months to renew them. Rotation is not automatic, and a rerun does not authorize arbitrary topology expansion.

## Ingress configuration and data flow

![Authenticated operator selects an allowlisted node; a generation-checked write reaches configured management targets. Public traffic follows separate TLS and HTTP backends.](assets/cluster-data.svg)

On the runtime host, `RT_INGRESS_CONFIG` must name an **absolute private JSON file path**. It is operator-owned configuration, not a browser-editable destination list:

```json
{
  "instances": [{"node_id": "node-a", "address": "192.0.2.10", "enabled": true}],
  "targets": [{"name": "edge-a", "url": "https://proxy-admin.example.com", "ca": "/secure/ca.pem", "cert": "/secure/client.pem", "key": "/secure/client.key"}]
}
```

Node IDs are strings. Each address is a bare IP without a scheme, port or path. Management URLs and TLS material come only from this operator preconfigured allowlist; never accept arbitrary client URL input. Protect the config, referenced credentials and **adjacent durable state**, and preserve them in the recovery plan. Do not clear durable state to dismiss a target error or overwrite it with an older generation on a running cluster.

HAProxy backend `rt_nodes` carries **TLS passthrough on port 443**; `rt_http` carries **HTTP on port 80**. Certificate termination remains downstream. Membership changes do not migrate App data, change placement or select a control leader. Keep management access private and authenticated.

## Read and change ingress status

`GET /api/admin/cluster/ingress` mirrors operator `GET /v1/cluster/ingress`:

```json
{
  "generation": 7,
  "targets": [{"name": "edge-a", "applied_generation": 7, "phase": "<phase>", "error": null}],
  "instances": [{"node_id": "node-a", "address": "192.0.2.10", "enabled": true}],
  "history": [{"at_ms": 1700000000000, "reason": "<reason>"}]
}
```

Generations and timestamps are numbers; names, IDs, addresses, phases and reasons are strings; enabled is boolean; error is a string or null. Compare every target's `applied_generation` with the top-level desired `generation`. Inspect phase and error, then probe traffic externally. A saved change, a null error or one successful target alone is not evidence that all targets applied it.

Select a string `node_id` from the configured instances, read the latest generation, then submit:

```text
PUT /api/admin/cluster/ingress
{"node_id":"node-a","enabled":false,"generation":7}
```

This mirrors `PUT /v1/cluster/ingress` and returns the same status shape. Existing authenticated admin mutation protections still apply; do not bypass session, Origin or CSRF checks.

| Status | Operator action |
|---|---|
| `200` | Inspect all targets and check traffic; do not confuse desired with applied state. |
| `409` stale | Read current state and reconsider the change; do not blindly replay. |
| `400` invalid | Correct the request using an allowlisted node ID, boolean and generation. |
| `403` denied | Use an authorized instance operator; App membership is not operator access. |
| `503` disabled | Check operator configuration; do not substitute a client-supplied target. |

## Migration fencing and rollback

Migration must preserve a single writable owner. Ordinary requests do not trigger migration: the separate migration control path preflights destination capacity and eligibility before source drain or fencing. Source admission drains and ownership fencing must be respected before the destination admits writes. Verify destination readiness, imported state and authoritative placement; never reopen both nodes to bypass a stalled move. An alive source process is not proof of current ownership.

Warm capacity and `cached_ready` do not promise zero-loss recovery. Inspect readiness details and unverified queue/blob domains before relying on standby recovery. In-memory hooks are not a replacement for durable App data replication or backups.

For rollback:

1. Remove the `RT_AUTO_BALANCE=1` opt-in through the normal runtime environment-change procedure to stop additional automatic moves.
2. Inspect authoritative placement and fences before using supported migration controls. Do not edit ownership records or force both nodes writable.
3. For an ingress-only reversal, read the current generation and submit a new change for an allowlisted node. Do not replay the old generation. Check every target, HTTP and TLS after the reversal.
4. For binary or data rollback, follow [Operations: Downgrades](operations.md#downgrades) and restore a compatible protected backup when required. Routing traffic back does not undo a schema migration or restore lost data.

## Acceptance before production traffic

Exercise these cases on an isolated cluster: operator read and update; denied non-operator access; an App reader seeing only their own App with pressure redacted; stale `409`; unknown-node and URL rejection; disabled `503`; target failure surviving restart; generation convergence and real HTTP/TLS probes after change and rollback. Exercise a failed migration without creating simultaneous writable owners. Read both diagrams at mobile width and with reduced motion. These are checks to perform, not claims of completed validation.
