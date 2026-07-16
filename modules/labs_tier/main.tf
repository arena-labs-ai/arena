locals {
  is_default      = var.tier_name == "default"
  hostname_suffix = local.is_default ? var.labs_domain : "${var.tier_name}.${var.labs_domain}"
  cert_primary    = "*.${local.hostname_suffix}"
  cert_sans       = local.is_default ? [var.labs_domain] : []
  prefix          = "ares-labs-${var.tier_name}"
  tags            = merge(var.tags, { Tier = var.tier_name })

  alias_records = merge(
    {
      wildcard_a    = { name = "*.${local.hostname_suffix}", type = "A" }
      wildcard_aaaa = { name = "*.${local.hostname_suffix}", type = "AAAA" }
    },
    local.is_default ? {
      apex_a    = { name = var.labs_domain, type = "A" }
      apex_aaaa = { name = var.labs_domain, type = "AAAA" }
    } : {},
  )
}

resource "aws_acm_certificate" "cert" {
  domain_name               = local.cert_primary
  subject_alternative_names = local.cert_sans
  validation_method         = "DNS"
  tags                      = local.tags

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
  zone_id         = var.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "cert" {
  certificate_arn         = aws_acm_certificate.cert.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]

  timeouts {
    create = "75m"
  }
}

resource "aws_security_group" "alb" {
  name        = "${local.prefix}-alb"
  description = "Labs ALB (${var.tier_name})."
  vpc_id      = var.vpc_id
  tags        = merge(local.tags, { Name = "${local.prefix}-alb" })
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_ingress_rule" "alb_http" {
  security_group_id = aws_security_group.alb.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

resource "aws_vpc_security_group_egress_rule" "alb_egress" {
  security_group_id = aws_security_group.alb.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_lb" "tier" {
  name               = local.prefix
  load_balancer_type = "application"
  internal           = false
  subnets            = var.public_subnet_ids
  security_groups    = [aws_security_group.alb.id]
  # Long-lived; per-lab churn is at the listener-rule level.
  enable_deletion_protection = true
  tags                       = local.tags
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.tier.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = aws_acm_certificate_validation.cert.certificate_arn

  # 404 (not 502/504) and never leak the ALB DNS name — DESIGN §3.3.
  # Spawner adds host-header rules at lab start.
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "Lab not found or expired."
      status_code  = "404"
    }
  }
}

resource "aws_lb_listener" "http_redirect" {
  load_balancer_arn = aws_lb.tier.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      protocol    = "HTTPS"
      port        = "443"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_wafv2_web_acl" "tier" {
  name        = local.prefix
  description = var.tier_config.description
  scope       = "REGIONAL"

  default_action {
    dynamic "allow" {
      for_each = var.tier_config.default_action == "allow" ? [1] : []
      content {}
    }
    dynamic "block" {
      for_each = var.tier_config.default_action == "block" ? [1] : []
      content {}
    }
  }

  dynamic "rule" {
    for_each = { for g in var.tier_config.managed_rule_groups : g.name => g }
    content {
      name     = rule.value.name
      priority = rule.value.priority

      override_action {
        dynamic "none" {
          for_each = rule.value.override_action == "none" ? [1] : []
          content {}
        }
        dynamic "count" {
          for_each = rule.value.override_action == "count" ? [1] : []
          content {}
        }
      }

      statement {
        managed_rule_group_statement {
          name        = rule.value.name
          vendor_name = rule.value.vendor_name
        }
      }

      visibility_config {
        cloudwatch_metrics_enabled = true
        sampled_requests_enabled   = true
        metric_name                = replace(rule.value.name, "/[^A-Za-z0-9_]/", "_")
      }
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    sampled_requests_enabled   = true
    metric_name                = local.prefix
  }

  tags = local.tags
}

resource "aws_wafv2_web_acl_association" "tier" {
  resource_arn = aws_lb.tier.arn
  web_acl_arn  = aws_wafv2_web_acl.tier.arn
}

resource "aws_cloudwatch_log_group" "waf" {
  # WAFv2 requires the `aws-waf-logs-` prefix on the log group name.
  name              = "aws-waf-logs-${local.prefix}"
  retention_in_days = 30
  tags              = local.tags
}

resource "aws_wafv2_web_acl_logging_configuration" "tier" {
  resource_arn            = aws_wafv2_web_acl.tier.arn
  log_destination_configs = [aws_cloudwatch_log_group.waf.arn]
}

resource "aws_route53_record" "alias" {
  for_each = local.alias_records
  zone_id  = var.zone_id
  name     = each.value.name
  type     = each.value.type
  alias {
    name                   = aws_lb.tier.dns_name
    zone_id                = aws_lb.tier.zone_id
    evaluate_target_health = false
  }
}
