variable "cluster_name" {
  description = "Name of the EKS cluster (and prefix for the VPC/node group it owns)."
  type        = string
  default     = "fetch"
}

variable "region" {
  description = "AWS region to deploy into."
  type        = string
  default     = "eu-west-2"
}

variable "kubernetes_version" {
  description = "EKS control plane version."
  type        = string
  default     = "1.31"
}

variable "vpc_cidr" {
  description = "CIDR block for the cluster's VPC."
  type        = string
  default     = "10.0.0.0/16"
}

variable "availability_zone_count" {
  description = "Number of AZs to spread subnets across. 2 is the practical minimum for anything calling itself highly available; kind (this project's local cluster) has exactly one \"zone\" by definition, which is the whole point of comparing the two in Phase 5.8's write-up."
  type        = number
  default     = 2
}

variable "node_instance_types" {
  description = "Instance type(s) for the managed node group. t3.medium is the smallest instance comfortably running this project's ~25 pods with the resource requests set in Phase 5.1 — sized for a demo/staging environment, not tuned for production traffic."
  type        = list(string)
  default     = ["t3.medium"]
}

variable "node_group_min_size" {
  type    = number
  default = 2
}

variable "node_group_max_size" {
  type    = number
  default = 4
}

variable "node_group_desired_size" {
  type    = number
  default = 2
}

variable "tags" {
  description = "Common tags applied to every resource this module creates."
  type        = map(string)
  default = {
    Project   = "fetch"
    ManagedBy = "terraform"
  }
}
