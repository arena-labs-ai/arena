variable "name" {
  type        = string
  description = "Resource name prefix (from root var.name)."
}

variable "monthly_budget_usd" {
  type        = string
  description = "Monthly AWS cost budget cap, in USD. The notification thresholds are percentages of this."
}

variable "alert_emails" {
  type        = list(string)
  description = "Email addresses that receive budget and cost-anomaly alerts."
  default     = []
}

variable "anomaly_threshold_usd" {
  type        = string
  description = "Minimum total impact (USD) of a detected cost anomaly before an alert is sent."
  default     = "100"
}

variable "tags" {
  type    = map(string)
  default = {}
}
