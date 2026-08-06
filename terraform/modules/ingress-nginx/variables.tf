variable "namespace" {
  description = "Namespace to install ingress-nginx into. Created if it doesn't already exist."
  type        = string
  default     = "ingress-nginx"
}

variable "chart_version" {
  description = "ingress-nginx Helm chart version. Pinned, not \"latest\" — same reasoning as every image tag pinned elsewhere in this repo (docker-compose.yml, k8s/ Deployments): a floating version means a fresh `terraform apply` can pull up a different controller build than the one that was actually tested."
  type        = string
  default     = "4.11.3" # ingress-nginx controller v1.11.3
}

variable "kind_provider" {
  description = "Whether this is running against a kind cluster (local dev) — swaps in the kind-specific values (hostNetwork/hostPort binding on the ingress-ready-labeled node) matching k8s/infra/ingress-nginx/deploy.yaml's existing kind provider manifest. Set to false for a real cloud cluster (EKS/GKE/AKS), which gets a real LoadBalancer Service instead."
  type        = bool
  default     = true
}
