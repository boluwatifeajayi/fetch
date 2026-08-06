# Not applied against the local kind cluster in this pass — ingress-nginx
# there was already installed straight from kind's own provider manifest
# (kubectl apply -f k8s/infra/ingress-nginx/deploy.yaml, see Phase 5.4).
# Adopting an already-running, non-Helm-installed set of objects into a
# Helm release retroactively is its own separate, riskier piece of work
# (Helm refuses to manage resources it doesn't already own without
# manual ownership annotations first) — not something to do as a side
# effect of "set up the basic Terraform files." This module exists so
# a *new* cluster (the aws/ environment's fresh EKS cluster, or a
# future from-scratch local rebuild) gets ingress-nginx the Terraform
# way from day one.
resource "helm_release" "ingress_nginx" {
  name             = "ingress-nginx"
  repository       = "https://kubernetes.github.io/ingress-nginx"
  chart            = "ingress-nginx"
  version          = var.chart_version
  namespace        = var.namespace
  create_namespace = true

  # kind has no cloud load balancer to hand out an external IP, so the
  # controller binds hostPort 80/443 directly on the node kind's own
  # extraPortMappings publish to the host (see k8s/kind-cluster.yaml) —
  # matching the "ingress-ready" node-selector kind's own kind-provider
  # manifest already uses. A real cloud cluster gets a real
  # LoadBalancer Service instead (values below skipped entirely).
  dynamic "set" {
    for_each = var.kind_provider ? [1] : []
    content {
      name  = "controller.hostPort.enabled"
      value = "true"
    }
  }

  dynamic "set" {
    for_each = var.kind_provider ? [1] : []
    content {
      name  = "controller.service.type"
      value = "NodePort"
    }
  }

  dynamic "set" {
    for_each = var.kind_provider ? [1] : []
    content {
      name  = "controller.nodeSelector.ingress-ready"
      value = "true"
    }
  }

  dynamic "set" {
    for_each = var.kind_provider ? [
      { name = "controller.tolerations[0].key", value = "node-role.kubernetes.io/control-plane" },
      { name = "controller.tolerations[0].operator", value = "Equal" },
      { name = "controller.tolerations[0].effect", value = "NoSchedule" },
    ] : []
    content {
      name  = set.value.name
      value = set.value.value
    }
  }
}
