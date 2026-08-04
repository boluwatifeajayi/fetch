# Phase 5.4 — Ingress Controller

Replaces the gateway's NodePort (`localhost:8080`, kept for continuity
but no longer the intended path) with a single Ingress controller on
ports 80/443, routing by `Host` header to whichever Service actually
owns that name — the standard shape of "how do four different things
share one IP/port pair without exposing a NodePort per service,"
`nginx.ingress.kubernetes.io`-flavored (`k8s/infra/ingress-nginx/`,
kind's own official provider manifest).

## Why this needed a cluster rebuild

kind's `extraPortMappings` (what actually publishes a container port to
the host) can only be set at cluster-creation time — there's no `kind
edit cluster` to add one to a running cluster. The standard kind+ingress
setup (per kind's own docs) needs 80/443 mapped *and* a node labeled
`ingress-ready=true` for the controller to bind hostPort 80/443 on it.
Neither existed on the cluster from Phases 5.1-5.3, so this phase's
`k8s/kind-cluster.yaml` update meant: `kind delete cluster` /
`kind create cluster` with the new config, then reloading every image
and reapplying every manifest from Phases 1 through 5.3 — genuinely
disruptive, not a config tweak, which is why it went to the user as an
explicit choice before doing it (recreate vs. `kubectl port-forward`
instead) rather than a unilateral call.

Real Postgres data was never at risk of being *lost* in the rebuild
(`pg_dumpall` before deleting, `psql` restore after the new StatefulSet
came up) — verified row counts matched exactly (3 users, 5 orders,
1 driver) before and after.

## What's exposed

| Host | Routes to | Service : port |
|---|---|---|
| `api.fetch.local` | gateway | `gateway:3000` |
| `grafana.fetch.local` | Grafana | `grafana:3000` |
| `jaeger.fetch.local` | Jaeger UI | `jaeger:16686` |
| `prometheus.fetch.local` | Prometheus | `prometheus:9090` |

Each is its own `Ingress` object living next to the Service it fronts
(`k8s/gateway/ingress.yaml`, `k8s/infra/grafana/ingress.yaml`, etc.),
same "manifests live with what they belong to" convention as every HPA
and VPA so far.

kind has no real DNS to register these `.local` names against, so they
only resolve with a local `/etc/hosts` entry — the one step in this
phase that has to happen outside `kubectl` (it needs root, and this
session has no way to supply a sudo password non-interactively):

```
sudo sh -c 'echo "127.0.0.1 api.fetch.local grafana.fetch.local jaeger.fetch.local prometheus.fetch.local" >> /etc/hosts'
```

## Verified live

Before that `/etc/hosts` line exists, host-based routing was proven
directly with explicit `Host` headers against the ingress controller's
own port 80 (`curl -H "Host: api.fetch.local" http://127.0.0.1/...`) —
functionally identical to what a browser does once DNS resolves the
name, just skipping the resolution step:

- All 4 hosts routed to the right backend (gateway `/health/live` → 200
  UP, Grafana `/api/health` → 200, Jaeger UI → 200, Prometheus
  `/-/healthy` → 200)
- An unmatched host (`nonexistent.fetch.local`) correctly got nginx's
  default-backend 404 — proof this is genuine Layer 7 host routing, not
  a pass-through that'd 200 on anything
- Full real request flow through the Ingress: login (RS256 JWT via
  auth-service) → `GET /orders` with that token → 5 real orders
  returned, the same data that survived the cluster rebuild
