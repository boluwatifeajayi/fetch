terraform {
  required_version = ">= 1.5"

  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.35"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 2.16"
    }
  }

  # Local backend, explicit rather than implicit-default — state lives
  # at environments/local/terraform.tfstate, gitignored (see
  # terraform/.gitignore) since it can contain sensitive data in plain
  # text. A team using this for real would move to a remote backend
  # (S3 + DynamoDB lock table, Terraform Cloud, etc.) the moment more
  # than one person touches it — see environments/aws/versions.tf for
  # where that's actually wired up.
  backend "local" {
    path = "terraform.tfstate"
  }
}
