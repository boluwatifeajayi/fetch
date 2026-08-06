# These 4 Ingress objects already exist, created via plain `kubectl
# apply` in Phase 5.4 (k8s/gateway/ingress.yaml,
# k8s/infra/{grafana,jaeger,prometheus}/ingress.yaml) — this is the
# proof-of-connection for Terraform's first pass at Fetch: definitions
# here match the live objects field-for-field, imported into state
# (see terraform/README.md for the exact import commands) rather than
# applied fresh, so `terraform plan` shows zero diff against a cluster
# that's already known-good and carrying real migrated data. Once
# adopted, k8s/*/ingress.yaml stop being edited directly — these
# resources are the source of truth going forward.
#
# ingress-nginx itself (the controller these route through) is NOT
# brought under Terraform here — see modules/ingress-nginx/main.tf's
# comment for why retroactively adopting an existing non-Helm install
# is a separate, riskier piece of work than importing 4 simple,
# independent Ingress objects.

resource "kubernetes_ingress_v1" "gateway" {
  metadata {
    name      = "gateway"
    namespace = "default"
    annotations = {
      "nginx.ingress.kubernetes.io/proxy-body-size" = "10m"
    }
  }
  spec {
    ingress_class_name = "nginx"
    rule {
      host = "api.fetch.local"
      http {
        path {
          path      = "/"
          path_type = "Prefix"
          backend {
            service {
              name = "gateway"
              port {
                number = 3000
              }
            }
          }
        }
      }
    }
  }
}

resource "kubernetes_ingress_v1" "grafana" {
  metadata {
    name      = "grafana"
    namespace = "default"
  }
  spec {
    ingress_class_name = "nginx"
    rule {
      host = "grafana.fetch.local"
      http {
        path {
          path      = "/"
          path_type = "Prefix"
          backend {
            service {
              name = "grafana"
              port {
                number = 3000
              }
            }
          }
        }
      }
    }
  }
}

resource "kubernetes_ingress_v1" "jaeger" {
  metadata {
    name      = "jaeger"
    namespace = "default"
  }
  spec {
    ingress_class_name = "nginx"
    rule {
      host = "jaeger.fetch.local"
      http {
        path {
          path      = "/"
          path_type = "Prefix"
          backend {
            service {
              name = "jaeger"
              port {
                number = 16686
              }
            }
          }
        }
      }
    }
  }
}

resource "kubernetes_ingress_v1" "prometheus" {
  metadata {
    name      = "prometheus"
    namespace = "default"
  }
  spec {
    ingress_class_name = "nginx"
    rule {
      host = "prometheus.fetch.local"
      http {
        path {
          path      = "/"
          path_type = "Prefix"
          backend {
            service {
              name = "prometheus"
              port {
                number = 9090
              }
            }
          }
        }
      }
    }
  }
}
