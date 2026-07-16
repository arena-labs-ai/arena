terraform {
  required_version = "~> 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

variable "name" {
  type = string
}

variable "alb_dns_name" {
  type        = string
  description = "DNS name of the origin ALB (e.g. arena-alb-XXX.us-west-2.elb.amazonaws.com)."
}

variable "aliases" {
  type        = list(string)
  default     = []
  description = "Custom domains served by this distribution. Empty = no aliases (default *.cloudfront.net cert)."
}

variable "acm_certificate_arn" {
  type        = string
  default     = ""
  description = "ACM cert (in us-east-1) for the aliases. Required when aliases is non-empty."
}

variable "tags" {
  type    = map(string)
  default = {}
}

# Caching disabled — this is a TLS-terminating proxy. Per-path caching for
# the SPA bundle is an obvious follow-up.
resource "aws_cloudfront_distribution" "main" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "${var.name} HTTPS frontend"
  price_class     = "PriceClass_100"
  aliases         = var.aliases

  origin {
    domain_name = var.alb_dns_name
    origin_id   = "alb"
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "http-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
    # CloudFront→ALB hop is HTTP. ALB clobbers X-Forwarded-Proto with its own
    # listener scheme (HTTP), so Keycloak would see "http" and emit non-Secure
    # cookies that the browser drops on cross-origin POST. The RFC 7239
    # `Forwarded` header isn't touched by the ALB — set it here, and Keycloak
    # reads it via KC_PROXY_HEADERS=forwarded.
    custom_header {
      name  = "Forwarded"
      value = "proto=https"
    }
  }

  default_cache_behavior {
    target_origin_id         = "alb"
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  # CloudFront rejects setting cloudfront_default_certificate alongside an
  # ACM cert — has to be one or the other.
  viewer_certificate {
    cloudfront_default_certificate = var.acm_certificate_arn == "" ? true : null
    acm_certificate_arn            = var.acm_certificate_arn == "" ? null : var.acm_certificate_arn
    ssl_support_method             = var.acm_certificate_arn == "" ? null : "sni-only"
    minimum_protocol_version       = var.acm_certificate_arn == "" ? null : "TLSv1.2_2021"
  }

  tags = var.tags
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_viewer" {
  name = "Managed-AllViewer"
}

output "domain_name" {
  value = aws_cloudfront_distribution.main.domain_name
}

output "url" {
  value = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "hosted_zone_id" {
  value = aws_cloudfront_distribution.main.hosted_zone_id
}
