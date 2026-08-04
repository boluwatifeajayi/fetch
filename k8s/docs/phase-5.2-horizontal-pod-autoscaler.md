# Phase 5.2 — Horizontal Pod Autoscaler

`gateway`, `order-api`, and `restaurant-service` each get an `autoscaling/v2`
HPA (`k8s/gateway/hpa.yaml`, `k8s/order-service/hpa-order-api.yaml`,
`k8s/restaurant-service/hpa.yaml`) targeting 50% CPU utilization —
percentage of each pod's own *request* from Phase 5.1, not an absolute
value. `order-worker` deliberately doesn't get one: it's a single logical
consumer of the saga-events queue, and scaling a queue consumer safely is
a competing-consumers problem (the Inbox pattern already solves elsewhere
in this codebase), not something a blind CPU-based HPA should touch.

The static `replicas:` field was removed from all three Deployments —
once an HPA owns a Deployment, leaving a hardcoded count there means the
next `kubectl apply` of that file resets replicas back to whatever's
written, briefly fighting the HPA until its next reconcile pass.

Needed metrics-server (installed in Phase 5.1) for any of this to work at
all — an HPA with no metrics source just shows `<unknown>` in `TARGETS`
forever.

## Real scale-up and scale-down, captured live

**Gateway** — hammered directly with `ab -n 50000 -c 50` against
`/health/live` (bypassing the Ingress-less NodePort at the time):

```
kubectl describe hpa gateway
  SuccessfulRescale   New size: 4; reason: cpu resource utilization (percentage of request) above target
  SuccessfulRescale   New size: 8; reason: cpu resource utilization (percentage of request) above target
  SuccessfulRescale   New size: 4; reason: All metrics below target
  SuccessfulRescale   New size: 2; reason: All metrics below target
```

CPU utilization peaked at **481% of the 50m request** (the container
briefly used ~240m fighting through the connection flood) — the HPA
scaled 2 → 4 → 8 (its `maxReplicas` ceiling) within about 20 seconds of
the load starting. After the load stopped, replicas held at 8 for
~5 minutes (the default scale-down stabilization window — HPA doesn't
scale down the instant utilization drops, to avoid flapping on a
momentary dip) before stepping back down 8 → 4 → 2.

**Restaurant-service** (Python/FastAPI, genuinely more CPU per request
than a Node.js proxy) crossed its target under the same kind of `ab`
load without needing anywhere near gateway's concurrency:

```
SuccessfulRescale   New size: 2; reason: cpu resource utilization (percentage of request) above target
SuccessfulRescale   New size: 1; reason: All metrics below target
```

**order-api** stayed at its `minReplicas: 2` throughout — CPU touched
55%/50% only briefly, never sustained long enough across the HPA's
sync window to trigger a scale event past its floor. Left as an honest
result rather than forcing a scale-up: not every service under moderate
load needs to scale, and minReplicas: 2 already gave it the headroom to
absorb the spike without falling over.

## Why fixed replicas fail (the actual problem this solves)

Before this phase, "how many replicas" was a number someone picked once
and left in the manifest — right for whatever traffic existed at the
time, wrong the moment real traffic looks different. Every scale event
above came from the same three numbers (CPU request from 5.1, target
utilization, min/max) doing exactly what a human on-call doing manual
`kubectl scale` would do, just automatically and within seconds instead
of whenever someone notices.

## Stabilization windows, concretely

Scale-*up* has no default stabilization delay — the HPA acted within one
~15s sync period of gateway crossing its target. Scale-*down* defaults to
a 300s window specifically because traffic dropping to zero for a moment
shouldn't immediately tear down capacity that might be needed again in
the next few seconds; the 8 → 4 → 2 step-down (not straight to 2) is the
default scale-down policy limiting how many pods can be removed per
window, for the same anti-flapping reason.
