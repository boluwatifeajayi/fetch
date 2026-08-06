output "release_name" {
  description = "The Helm release name for ingress-nginx."
  value       = helm_release.ingress_nginx.name
}

output "namespace" {
  description = "Namespace ingress-nginx was installed into."
  value       = helm_release.ingress_nginx.namespace
}
