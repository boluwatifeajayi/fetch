variable "region" {
  description = "AWS region to deploy into."
  type        = string
  default     = "eu-west-2"
}

variable "cluster_name" {
  type    = string
  default = "fetch"
}

variable "kubernetes_version" {
  type    = string
  default = "1.31"
}

variable "node_instance_types" {
  type    = list(string)
  default = ["t3.medium"]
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

variable "install_ingress_nginx" {
  description = "Whether to install ingress-nginx via the shared module. On EKS this provisions a real AWS Network Load Balancer the moment it's applied — leave true for parity with the local environment, but it's a real (if inexpensive) billed resource, called out explicitly rather than left implicit."
  type        = bool
  default     = true
}
