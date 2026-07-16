variable "tier_name" {
  type        = string
  description = "Logical tier name. The literal string `default` is special — it owns the labs apex and bare wildcard. Other names own a one-label-deep wildcard prefix."
}

variable "tier_config" {
  type = object({
    description    = string
    default_action = string
    managed_rule_groups = list(object({
      name            = string
      vendor_name     = string
      priority        = number
      override_action = string
    }))
  })
  description = "WAF configuration. See modules/labs/main.tf for the catalog."
}

variable "labs_domain" {
  type        = string
  description = "Apex labs domain (e.g. labs.example.com)."
}

variable "zone_id" {
  type        = string
  description = "Route53 zone ID for var.labs_domain."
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
