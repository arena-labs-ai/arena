variable "protect_databases" {
  type        = bool
  description = "Enable deletion protection on the platform databases."
}

variable "skip_database_final_snapshot" {
  type        = bool
  description = "Skip final RDS snapshots when databases are deleted."
}
