variable "kubeconfig_path" {
  description = "Path to the kubeconfig file that has the kind-fetch context."
  type        = string
  default     = "~/.kube/config"
}

variable "kubeconfig_context" {
  description = "kubeconfig context for the kind cluster (see k8s/kind-cluster.yaml — cluster name \"fetch\" becomes context \"kind-fetch\")."
  type        = string
  default     = "kind-fetch"
}
