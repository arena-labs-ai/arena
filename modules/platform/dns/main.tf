# Assumes the public hosted zone for var.domain already exists in Route53
# (Route53's registrar auto-creates it on registration; for domains registered
# elsewhere, create the zone manually and delegate from the registrar).

terraform {
  required_version = "~> 1.10"
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.0"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

variable "domain" {
  type        = string
  description = "Apex domain the platform is served at (e.g. punkhazard.click). The zone must already exist in Route53."
}

variable "cloudfront_domain_name" {
  type        = string
  description = "CloudFront distribution domain (e.g. d3xxx.cloudfront.net). Output of the cdn module."
}

variable "cloudfront_hosted_zone_id" {
  type        = string
  description = "CloudFront's hosted zone ID. Output of the cdn module. Static across all distributions but kept as a variable for clarity."
}

variable "tags" {
  type    = map(string)
  default = {}
}

data "aws_route53_zone" "main" {
  name = var.domain
}

resource "aws_acm_certificate" "cert" {
  provider                  = aws.us_east_1
  domain_name               = var.domain
  subject_alternative_names = ["*.${var.domain}"]
  validation_method         = "DNS"
  tags                      = var.tags

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "cert_validation" {
  for_each = {
    for d in aws_acm_certificate.cert.domain_validation_options : d.domain_name => {
      name   = d.resource_record_name
      record = d.resource_record_value
      type   = d.resource_record_type
    }
  }
  zone_id         = data.aws_route53_zone.main.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "cert" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.cert.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

resource "aws_route53_record" "apex_a" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.domain
  type    = "A"
  alias {
    name                   = var.cloudfront_domain_name
    zone_id                = var.cloudfront_hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "apex_aaaa" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = var.domain
  type    = "AAAA"
  alias {
    name                   = var.cloudfront_domain_name
    zone_id                = var.cloudfront_hosted_zone_id
    evaluate_target_health = false
  }
}

output "certificate_arn" {
  value       = aws_acm_certificate_validation.cert.certificate_arn
  description = "ARN of the validated ACM cert, in us-east-1. Pass to the cdn module."
}

output "name_servers" {
  value       = data.aws_route53_zone.main.name_servers
  description = "Configure these at your registrar if you registered the domain elsewhere."
}
