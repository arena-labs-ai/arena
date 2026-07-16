variable "labs_domain" {
  type        = string
  description = "Registrable domain for untrusted lab instances. Zone must already exist in Route53 (auto-created by the registrar at purchase)."
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "tags" {
  type    = map(string)
  default = {}
}
