module "eks" {
  source = "../../modules/eks"

  cluster_name            = var.cluster_name
  region                  = var.region
  kubernetes_version      = var.kubernetes_version
  node_instance_types     = var.node_instance_types
  node_group_min_size     = var.node_group_min_size
  node_group_max_size     = var.node_group_max_size
  node_group_desired_size = var.node_group_desired_size
}

# ingress-nginx here provisions a real AWS Network Load Balancer the
# moment this applies (controller.service.type defaults to LoadBalancer
# on a real cloud provider, unlike the kind_provider=true path in
# environments/local, which never runs this module at all) — a real,
# if modest, per-hour billed resource, not a free side effect.
module "ingress_nginx" {
  source = "../../modules/ingress-nginx"
  count  = var.install_ingress_nginx ? 1 : 0

  kind_provider = false

  depends_on = [module.eks]
}
