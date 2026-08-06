# Uses the community terraform-aws-modules registry modules rather than
# hand-rolled aws_eks_cluster/aws_vpc resources — this is the standard,
# widely-adopted way to stand up an EKS cluster in Terraform (correct
# IAM roles, OIDC provider for IRSA, security groups, and subnet tagging
# for the AWS load balancer controller are all easy to get subtly wrong
# hand-rolled, and these modules are maintained specifically to keep up
# with AWS/EKS changes).

data "aws_availability_zones" "available" {
  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

locals {
  azs = slice(data.aws_availability_zones.available.names, 0, var.availability_zone_count)

  # /24 per subnet, public block starting at .0.0, private block
  # starting well clear of it — arbitrary but deterministic, doesn't
  # need tuning for a demo-sized cluster.
  private_subnets = [for i, az in local.azs : cidrsubnet(var.vpc_cidr, 8, i)]
  public_subnets  = [for i, az in local.azs : cidrsubnet(var.vpc_cidr, 8, i + 100)]
}

module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 5.13"

  name = "${var.cluster_name}-vpc"
  cidr = var.vpc_cidr

  azs             = local.azs
  private_subnets = local.private_subnets
  public_subnets  = local.public_subnets

  enable_nat_gateway = true
  # Single NAT gateway, not one per AZ — real production HA wants one
  # per AZ (an AZ outage shouldn't take every private subnet's egress
  # down with it), but that's also the single biggest line item in an
  # EKS demo's AWS bill (~$32/mo per extra NAT gateway on top of
  # $0.045/hr of data processing). One is the right tradeoff until this
  # is actually carrying real traffic.
  single_nat_gateway = true

  enable_dns_hostnames = true
  enable_dns_support   = true

  # Required tags for the in-cluster AWS Load Balancer Controller /
  # Kubernetes's own AWS cloud-provider integration to auto-discover
  # which subnets to place ELBs/NLBs into.
  public_subnet_tags = {
    "kubernetes.io/role/elb"                    = "1"
    "kubernetes.io/cluster/${var.cluster_name}" = "shared"
  }
  private_subnet_tags = {
    "kubernetes.io/role/internal-elb"           = "1"
    "kubernetes.io/cluster/${var.cluster_name}" = "shared"
  }

  tags = var.tags
}

module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 20.31"

  cluster_name    = var.cluster_name
  cluster_version = var.kubernetes_version

  vpc_id                   = module.vpc.vpc_id
  subnet_ids               = module.vpc.private_subnets
  control_plane_subnet_ids = module.vpc.private_subnets

  # Public endpoint on, for the same reason kind's API server is
  # reachable at 127.0.0.1 with no extra networking setup — this is a
  # demo/learning cluster, not a locked-down production one. A real
  # production cluster would set this false and reach the API server
  # only through a VPN/bastion/peered network.
  cluster_endpoint_public_access  = true
  cluster_endpoint_private_access = true

  enable_cluster_creator_admin_permissions = true

  eks_managed_node_groups = {
    default = {
      instance_types = var.node_instance_types
      min_size       = var.node_group_min_size
      max_size       = var.node_group_max_size
      desired_size   = var.node_group_desired_size
      capacity_type  = "ON_DEMAND"
    }
  }

  tags = var.tags
}
