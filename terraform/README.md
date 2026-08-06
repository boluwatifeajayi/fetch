# Fetch — Terraform

Infrastructure-as-code for Fetch's Kubernetes layer, on top of everything
built manually in `k8s/` across Phases 1-5.4. Two environments, sharing
two reusable modules:

```
terraform/
├── modules/
│   ├── eks/             AWS-specific: VPC + EKS cluster + managed node group
│   └── ingress-nginx/   Provider-agnostic: installs ingress-nginx via Helm
└── environments/
    ├── local/           Targets the existing kind cluster (kind-fetch)
    └── aws/             Targets a from-scratch EKS cluster
```

## `environments/local` — the kind cluster you already have

This does **not** create the kind cluster itself — that's still
`kind create cluster --config k8s/kind-cluster.yaml` (see the repo
root README and `k8s/docs/`). kind's own port-mapping/node-label
constraints (extraPortMappings can only be set at cluster-creation
time — see `k8s/docs/phase-5.4-ingress-controller.md`) make "Terraform
also owns cluster creation" a bigger, separate piece of work with real
risk to the live cluster's data, not something to bolt on as a side
effect of introducing Terraform.

What it does manage: the 4 `Ingress` objects from Phase 5.4
(`api.fetch.local`, `grafana.fetch.local`, `jaeger.fetch.local`,
`prometheus.fetch.local`), **imported** from the live cluster rather
than created fresh — they already existed (`kubectl apply`'d in Phase
5.4), so this environment adopted them into Terraform state instead of
re-creating them:

```bash
cd terraform/environments/local
terraform init
terraform import kubernetes_ingress_v1.gateway    default/gateway
terraform import kubernetes_ingress_v1.grafana    default/grafana
terraform import kubernetes_ingress_v1.jaeger     default/jaeger
terraform import kubernetes_ingress_v1.prometheus default/prometheus
terraform plan   # should show "No changes" once imported
```

Verified live: after import, `terraform plan` reports "No changes. Your
infrastructure matches the configuration" — genuine proof this is
talking to the real cluster (25+ pods, real migrated Postgres data),
not a fresh/parallel one, and that adopting existing infra into
Terraform doesn't require destroying and recreating it.

**From here on**, edit these 4 Ingress objects through
`terraform/environments/local/main.tf`, not `kubectl apply` against
`k8s/gateway/ingress.yaml` / `k8s/infra/{grafana,jaeger,prometheus}/
ingress.yaml` directly — those files still describe the same objects
(useful as a reference / for the `kubectl apply` workflow the rest of
`k8s/` still uses) but Terraform's state is now the actual source of
truth for these 4 specifically. Two tools fighting over the same live
object by both "owning" it is how config drifts silently.

ingress-nginx itself (the controller these route through) is **not**
brought under Terraform here. It's already running from kind's own
provider manifest (`kubectl apply -f k8s/infra/ingress-nginx/
deploy.yaml`) rather than Helm, and retroactively adopting a
non-Helm-installed release is a real separate migration (Helm refuses
to manage objects it doesn't already own without manually annotating
them first) — not something to rush through as a side effect of "get
Terraform's basic files in place."

## `environments/aws` — real cloud infrastructure, not yet applied

This is real, complete, usable Terraform — a VPC (`modules/eks`'s own
subnetting, one NAT gateway) plus an EKS cluster with a managed node
group, and `modules/ingress-nginx` reused with `kind_provider = false`
(gets a real AWS Network Load Balancer instead of kind's hostPort
binding). **Nothing here has been applied.** `terraform init` and
`terraform validate` both pass — the code is syntactically correct and
uses the standard `terraform-aws-modules` registry modules — but there
is no EKS cluster, no VPC, and no AWS bill from this yet.

### What actually happens if you apply this

Roughly, at on-demand pricing in `eu-west-2`:

| Resource | Approx. cost |
|---|---|
| EKS control plane | $0.10/hr (~$73/mo) flat, regardless of cluster size |
| 2× `t3.medium` nodes | ~$0.0832/hr each (~$120/mo combined) |
| 1 NAT gateway | ~$0.045/hr + data processing (~$32/mo) |
| Network Load Balancer (ingress-nginx) | ~$0.0225/hr + per-GB (~$16/mo) |

Call it **~$240-260/month** left running continuously, before any data
transfer or additional AWS services. None of this is a fixed quote —
verify current pricing for your region before applying anything.

### Before running this for real

1. `aws configure` (or `AWS_PROFILE`/`AWS_ACCESS_KEY_ID`+`AWS_SECRET_ACCESS_KEY`)
   with credentials for the account you actually want this in. No
   credentials are configured in this environment as of writing this —
   `aws sts get-caller-identity` returns `NoCredentials`.
2. Bootstrap remote state first (`environments/aws/versions.tf`'s `s3`
   backend block is commented out on purpose — the bucket/DynamoDB
   table it names don't exist yet). Either create them by hand or with
   a tiny one-off bootstrap config, then uncomment the backend block
   and run `terraform init -migrate-state`.
3. `cp terraform.tfvars.example terraform.tfvars`, adjust region/sizing,
   then `terraform plan` and read the plan output carefully before
   `terraform apply`.
4. Once applied: `aws eks update-kubeconfig --name fetch --region
   eu-west-2` (also given as the `configure_kubectl` output) to point
   `kubectl` at it, then the rest of `k8s/` (every Deployment/Service/
   ConfigMap/Secret from Phases 1-5.3) still applies with plain
   `kubectl apply -f` against the new cluster — this Terraform doesn't
   (yet) manage the application layer, only the cluster + ingress
   controller it runs on.
5. `terraform destroy` when done, to stop the hourly charges above.

## State handling

- `environments/local/*.tfstate` — local backend, gitignored. Contains
  only the 4 Ingress objects' full resource state, nothing secret, but
  kept out of git anyway as a blanket rule (`terraform/.gitignore`).
- `environments/aws/*.tfstate` — **not yet backed by anything** (the S3
  backend is commented out until the bucket exists). Applying against
  the default local backend before that bucket exists would leave the
  only copy of a real EKS cluster's state on one laptop — bootstrap
  remote state before the first real apply, not after.
- `*.tfvars` are gitignored everywhere; only `*.tfvars.example`
  templates are tracked — same convention as `.env`/`.env.example` and
  `k8s/**/secret.yaml`/`secret.yaml.example` elsewhere in this repo.

## Why modules are split the way they are

`modules/ingress-nginx` is provider-agnostic on purpose — same Helm
chart, same module, used by both environments, with one boolean
(`kind_provider`) switching between kind's hostPort/nodeSelector
approach and a real cloud LoadBalancer Service. This is the same
"local and cloud are the same application, different plumbing"
principle Phase 5.6 (Kustomize) will apply to the application
manifests themselves — Terraform's version of it starts here, at the
infrastructure layer.

`modules/eks` is AWS-specific and does not try to also model what a kind
cluster "is" — kind isn't a real infrastructure API to reconcile
against the way EKS/GKE/AKS are (there's a community `tehcyx/kind`
Terraform provider, but modeling kind cluster creation through it here
would mean either destroying and recreating this project's live,
already-migrated cluster to bring it under that management, or trying
to import a resource type not every provider supports importing
cleanly — a bigger, riskier decision than the one made for this pass).
