output "url" {
  value       = local.public_url
  description = "Public HTTPS URL of the platform."
}

output "dns_name_servers" {
  value       = var.domain == "" ? [] : module.dns[0].name_servers
  description = "Configure these at your registrar if you registered the domain outside Route53. Empty when domain is unset."
}

output "vpc_id" {
  value = module.network.vpc_id
}

output "public_subnet_ids" {
  value       = module.network.public_subnet_ids
  description = "Public subnets — labs ALBs deploy into these."
}
