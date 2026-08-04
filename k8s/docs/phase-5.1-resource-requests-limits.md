# Phase 5.1 — Resource Requests & Limits

Every Deployment/StatefulSet in `k8s/` now declares `resources.requests` and
`resources.limits` for CPU and memory. Values are sized from real
`kubectl top` output after the fact (see below), not guessed cold — small
Node.js proxies get less than Python/FastAPI services, Postgres gets the
most of anything.

## QoS classes actually assigned

```
kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass
```

- **Guaranteed** (`requests == limits`): `postgres-0` only. Deliberate —
  it's the one genuinely stateful workload and the piece where an
  eviction-under-memory-pressure or a throttled-mid-checkpoint story is
  worst. Guaranteed pods are the last the kubelet evicts under node
  pressure and the only class exempt from CPU CFS throttling being used
  as an eviction signal.
- **Burstable** (`limits > requests`) everywhere else — the standard
  choice: reserve what a service normally needs, allow it to burst into
  slack capacity, but still cap it so one bad deploy can't starve its
  neighbours.
- **BestEffort** (no requests/limits at all): none, by design — this was
  the whole point of the phase. `kubectl describe pod` on any BestEffort
  pod would show blank Requests/Limits and put it first in line for
  eviction under any node pressure; every workload here opted out of that
  by declaring both.

## Observed: CPU throttling

`auth-service`'s CPU limit (300m) was hit directly with concurrent
`bcrypt.compare` calls (`ab -n 60 -c 10` against `/auth/login`, bypassing
the gateway's rate limiter):

```
Requests per second:    0.74 [#/sec] (mean)
Time per request:       13449.861 [ms] (mean)
```

`/sys/fs/cgroup/cpu.stat` inside the container after the run:

```
nr_periods 3213
nr_throttled 3121     # 97% of CPU scheduling periods hit the limit
throttled_usec 356930663   # ~357 seconds of cumulative throttled time
```

bcrypt is deliberately CPU-expensive (that's the whole point of using it
for password hashing), so a 300m limit turns concurrent logins into a
queue — each request's `Time per request` above is mostly time spent
waiting for CPU, not computing. This is the direct, observable mechanism
behind "why did my login endpoint get slow under load" in a
resource-constrained container, reproduced on purpose.

## Observed: OOMKilled

Temporarily patched `notification-api` (never committed to git) to
`requests: {cpu: 10m, memory: 8Mi}` / `limits: {cpu: 50m, memory: 12Mi}` —
below its actual ~22Mi resting footprint — and watched it crash-loop:

```
Last State:     Terminated
  Reason:       OOMKilled
  Exit Code:    137
Restart Count:  2
```

Reverted immediately after capturing this (`kubectl apply -f
k8s/notification-service/api-deployment.yaml`) — the committed manifest
was never touched. Exit code 137 = 128 + SIGKILL(9): the kernel's cgroup
OOM killer, not the app crashing on its own — no amount of application-
level error handling catches this, only a correctly-sized memory limit
(or the pod being allowed to actually use what it needs) prevents it.

## Scheduler decisions

This cluster is a single kind node, so there's no real bin-packing
decision to observe (every pod lands on `fetch-control-plane` regardless
of its requests) — the caveat worth knowing: on a multi-node cluster, the
scheduler's node-fit calculation is based entirely on **requests**, never
limits or live usage. A node with 2 CPU free but a pod requesting 2.5 CPU
won't get scheduled there even if the pod would only ever burst to 500m in
practice — this is the direct link between "how tightly you size
requests" and "how densely pods pack onto real hardware," and is exactly
the guesswork Phase 5.3's VPA aims to replace with real recommendations.
