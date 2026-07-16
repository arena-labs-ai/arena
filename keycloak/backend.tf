# See /backend-common.tfbackend.example for the shared backend config (copy it to
# /backend-common.tfbackend and fill in your account id; CI derives it via
# `aws sts get-caller-identity`). The per-root state key is passed at init time
# via `-backend-config="key=keycloak.tfstate"`.
terraform {
  backend "s3" {}
}
