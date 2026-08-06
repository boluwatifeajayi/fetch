output "ingress_hosts" {
  description = "Hostnames routed by the Terraform-managed Ingress objects (need /etc/hosts entries, see k8s/docs/phase-5.4-ingress-controller.md)."
  value = [
    kubernetes_ingress_v1.gateway.spec[0].rule[0].host,
    kubernetes_ingress_v1.grafana.spec[0].rule[0].host,
    kubernetes_ingress_v1.jaeger.spec[0].rule[0].host,
    kubernetes_ingress_v1.prometheus.spec[0].rule[0].host,
  ]
}
