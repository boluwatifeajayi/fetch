provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "fetch"
      ManagedBy = "terraform"
      Env       = "aws"
    }
  }
}

# Auth token for the kubernetes/helm providers below — short-lived
# (~15 min), which is why it's a data source re-evaluated on every
# plan/apply rather than a static credential anywhere in this repo.
data "aws_eks_cluster_auth" "this" {
  name = module.eks.cluster_name
}

# Only resolvable once module.eks exists — this is exactly why the AWS
# environment can't be applied in one blind step the way environments/
# local's provider config (pointed at an already-running kind cluster)
# can: `terraform apply` here has to create the EKS cluster before
# these provider blocks have anything real to authenticate against.
# Terraform handles the ordering correctly (it defers provider
# configuration that depends on resource attributes), but it does mean
# the very first apply against a brand-new AWS account needs to run to
# completion in one go, not interrupted mid-way.
provider "kubernetes" {
  host                   = module.eks.cluster_endpoint
  cluster_ca_certificate = base64decode(module.eks.cluster_ca_data)
  token                  = data.aws_eks_cluster_auth.this.token
}

provider "helm" {
  kubernetes {
    host                   = module.eks.cluster_endpoint
    cluster_ca_certificate = base64decode(module.eks.cluster_ca_data)
    token                  = data.aws_eks_cluster_auth.this.token
  }
}
