# Phase 5.3 — Vertical Pod Autoscaler

VPA isn't a built-in Kubernetes API — it's a separate project
(`kubernetes/autoscaler`, `vertical-pod-autoscaler/`) with its own
recommender, updater, and admission-controller Deployments, installed
into `kube-system` via its own `hack/vpa-up.sh` installer (which
generates the admission webhook's self-signed TLS cert as part of
install — not something a plain `kubectl apply` of a static manifest
set handles on its own, which is why this isn't tracked as a `k8s/`
manifest the way metrics-server was in Phase 5.1).

One `VerticalPodAutoscaler` object per app-tier Deployment (11 total —
every service from the Kubernetes migration except the Python/FastAPI
`*-api`/`*-worker` split's shared infra), each living next to its
Deployment (`k8s/gateway/vpa.yaml`, `k8s/order-service/vpa-api.yaml`,
etc.), all with `updatePolicy.updateMode: "Off"`.

## Why "Off" mode specifically

Three VPA objects here (`gateway`, `restaurant-service`, `order-api`)
target the exact same Deployments Phase 5.2's HPAs already manage on
CPU. `updateMode: "Off"` means the recommender still computes and
publishes recommendations (`.status.recommendation`, visible via
`kubectl describe vpa`), but nothing ever *acts* on them — no pod
eviction, no resize. That's what makes this safe to run alongside an
HPA on the same object. `Auto`/`Recreate` mode would be a real conflict:
VPA changing the container's own CPU request while the HPA is
simultaneously calculating "current usage as % of that same request"
creates a moving target both controllers are reading from and writing
to — this is the literal mechanism behind "why VPA and HPA conflict,"
not just a compatibility warning in the docs.

## What VPA actually recommended — and the honest caveat

```
kubectl get vpa
NAME                  MODE   CPU   MEM     PROVIDED
gateway               Off    25m   250Mi   True
auth-service          Off    25m   250Mi   True
restaurant-service    Off    25m   250Mi   True
order-api             Off    25m   250Mi   True
... (all 11 identical)
```

Every single service — despite genuinely different real footprints (see
Phase 5.1's `kubectl top`: gateway ~25-30Mi at rest, restaurant-service
~70Mi, Python services generally heavier than the Node ones) —
converged to the exact same target: **25m CPU / 250Mi memory**. That's
not a coincidence or a bug; it's VPA's recommender falling back to its
built-in safety-net minimums because none of these Deployments have
existed long enough (its default histogram half-life for both CPU and
memory is on the order of a day) to have real, differentiated learned
history yet. The `upperBound` values make this obvious — they range from
13-17 *cores* and tens of *gigabytes* of memory across every service,
which is the recommender's statistical confidence bound blowing wide
open when it has almost no data to be confident about, not a real
usage-based ceiling.

This is the actual, unglamorous truth about adopting VPA: it is not an
instant oracle. A fresh install's recommendations in the first few
minutes are not trustworthy, and the honest comparison against Phase
5.1's manual values right now is "wait longer, don't act on this yet" —
which is exactly why real-world VPA adoption runs in recommendation-only
mode for days to weeks, watching `.status.recommendation` converge
against real production traffic patterns, before anyone considers
flipping a single workload to `Auto`.

## Comparing against Phase 5.1's manual values (once meaningful)

The right comparison point isn't "VPA's Day 1 numbers vs. my guesses" —
it's Phase 5.1's own real `kubectl top` snapshot (taken after the
resource-limits rollout, under light real traffic), since that's actual
measured usage rather than either side's estimate:

| Service | Phase 5.1 manual request | Real `kubectl top` (5.1) |
|---|---|---|
| gateway | 50m / 96Mi | ~2-6m / 25-32Mi |
| auth-service | 75m / 128Mi | ~2m / 43Mi |
| restaurant-service | 100m / 128Mi | ~5m / 71Mi |
| order-api | 50m / 96Mi | ~4-6m / 42-43Mi |
| driver-api | 100m / 128Mi | ~6-7m / 70-73Mi |
| payment-api | 100m / 128Mi | ~6m / 70-71Mi |

Manual requests were deliberately sized with headroom above idle
(a request that exactly matches idle usage means every request handled
under real concurrency immediately looks like a burst against it) —
which is the right instinct, but exactly the kind of judgment call VPA
exists to replace with data once it's actually had time to watch this
system live.
