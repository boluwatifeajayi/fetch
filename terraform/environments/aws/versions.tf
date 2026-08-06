terraform {
  required_version = ">= 1.5"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.35"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 2.16"
    }
  }

  # Remote state, unlike environments/local — this environment is
  # meant to be applied by more than one person/machine over time (or
  # from CI), so state needs to live somewhere shared and lockable, not
  # on whoever's laptop ran `terraform apply` first. The bucket/table
  # below don't exist yet — this is the intended target, not something
  # already provisioned; bootstrap them once (e.g. by hand, or a
  # one-off `terraform apply` of a tiny separate bootstrap config) then
  # uncomment. Left commented rather than pointing at a placeholder
  # name so `terraform init` here fails loudly instead of silently
  # writing real state to a bucket that doesn't exist or that someone
  # else owns.
  #
  # backend "s3" {
  #   bucket         = "fetch-terraform-state"
  #   key            = "aws/terraform.tfstate"
  #   region         = "eu-west-2"
  #   dynamodb_table = "fetch-terraform-locks"
  #   encrypt        = true
  # }
}
