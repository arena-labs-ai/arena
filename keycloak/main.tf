provider "aws" {
  region = var.region
}

data "aws_caller_identity" "current" {}

locals {
  tfstate_bucket = "ares-tofu-state-${data.aws_caller_identity.current.account_id}-${var.region}"
}

data "terraform_remote_state" "platform" {
  backend = "s3"
  config = {
    bucket = local.tfstate_bucket
    key    = "terraform.tfstate"
    region = var.region
  }
}

data "aws_secretsmanager_secret_version" "keycloak_admin" {
  secret_id = "ares/keycloak/admin-password"
}

# OAuth app credentials for the federated IDPs. One secret per provider,
# JSON-shaped: {"client_id": "...", "client_secret": "..."}. Register the
# OAuth apps externally, then drop the JSON into Secrets Manager out-of-
# band. Callback URLs:
#   https://<platform_domain>/auth/realms/ares/broker/github/endpoint
#   https://<platform_domain>/auth/realms/ares/broker/google/endpoint
data "aws_secretsmanager_secret_version" "github_oauth" {
  secret_id = "arena/oauth/github"
}

data "aws_secretsmanager_secret_version" "google_oauth" {
  secret_id = "ares/oauth/google"
}

# Shared password for the per-tier seed users (free/premium/admin). Created
# out-of-band, plain string. Not temporary: the seed inboxes aren't real, so
# there is no email-based reset — the secret IS the credential.
data "aws_secretsmanager_secret_version" "seed_user_password" {
  secret_id = "ares/keycloak/seed-user-password"
}

locals {
  github_oauth = jsondecode(data.aws_secretsmanager_secret_version.github_oauth.secret_string)
  google_oauth = jsondecode(data.aws_secretsmanager_secret_version.google_oauth.secret_string)
}

provider "keycloak" {
  client_id     = "admin-cli"
  username      = "admin"
  password      = data.aws_secretsmanager_secret_version.keycloak_admin.secret_string
  url           = data.terraform_remote_state.platform.outputs.url
  base_path     = "/auth"
  initial_login = true
}

resource "keycloak_realm" "ares" {
  realm                          = "ares"
  display_name                   = "ARENA"
  enabled                        = true
  registration_allowed           = false
  registration_email_as_username = true
  remember_me                    = true
  login_with_email_allowed       = true
  duplicate_emails_allowed       = false
  reset_password_allowed         = true
  edit_username_allowed          = false
  ssl_required                   = "external"
  # ARENA-branded login page, baked into the custom Keycloak image
  # (platform/keycloak/Dockerfile + the keycloak task def's ECR image).
  # `arena-local` = social providers + username/password form, temporarily on
  # prod for the seed users. Flip back to `arena` (social-only) to drop the form.
  login_theme                  = "arena-local"
  access_token_lifespan        = "5m"
  sso_session_idle_timeout     = "30m"
  sso_session_max_lifespan     = "10h"
  offline_session_idle_timeout = "720h"

  security_defenses {
    brute_force_detection {
      permanent_lockout = false
    }
  }
}

resource "keycloak_role" "free" {
  realm_id    = keycloak_realm.ares.id
  name        = "ares-free"
  description = "Free tier — default role for ARENA end users"
}

resource "keycloak_role" "premium" {
  realm_id    = keycloak_realm.ares.id
  name        = "ares-premium"
  description = "Premium tier for ARENA end users"
}

resource "keycloak_role" "admin" {
  realm_id    = keycloak_realm.ares.id
  name        = "ares-admin"
  description = "Administrative access to ARENA — sees all labs"
}

resource "keycloak_default_roles" "default" {
  realm_id      = keycloak_realm.ares.id
  default_roles = [keycloak_role.free.name]
}

resource "keycloak_openid_client" "web" {
  realm_id                     = keycloak_realm.ares.id
  client_id                    = "ares-web"
  name                         = "ARENA Web SPA"
  enabled                      = true
  access_type                  = "PUBLIC"
  standard_flow_enabled        = true
  implicit_flow_enabled        = false
  direct_access_grants_enabled = false
  service_accounts_enabled     = false
  pkce_code_challenge_method   = "S256"
  frontchannel_logout_enabled  = true

  valid_redirect_uris = concat(
    ["${data.terraform_remote_state.platform.outputs.url}/*"],
    var.extra_redirect_uris,
  )

  valid_post_logout_redirect_uris = concat(
    ["${data.terraform_remote_state.platform.outputs.url}/*"],
    var.extra_redirect_uris,
  )

  web_origins = ["+"]
}

resource "keycloak_openid_client" "cli" {
  realm_id                     = keycloak_realm.ares.id
  client_id                    = "arena-cli"
  name                         = "ARENA CLI"
  enabled                      = true
  access_type                  = "PUBLIC"
  standard_flow_enabled        = true
  implicit_flow_enabled        = false
  direct_access_grants_enabled = false
  service_accounts_enabled     = false
  pkce_code_challenge_method   = "S256"

  # RFC 8252 loopback exemption — Keycloak ignores the ephemeral port only when the URI omits it.
  valid_redirect_uris = ["http://127.0.0.1/callback"]
}

resource "keycloak_openid_client_optional_scopes" "cli" {
  realm_id        = keycloak_realm.ares.id
  client_id       = keycloak_openid_client.cli.id
  optional_scopes = ["offline_access"]
}

resource "keycloak_openid_audience_protocol_mapper" "api_audience" {
  for_each = {
    web = keycloak_openid_client.web.id
    cli = keycloak_openid_client.cli.id
  }
  realm_id                 = keycloak_realm.ares.id
  client_id                = each.value
  name                     = "arena-api-audience"
  included_custom_audience = var.oidc_audience
  add_to_id_token          = false
  add_to_access_token      = true
}

resource "keycloak_user" "seed_admin" {
  realm_id       = keycloak_realm.ares.id
  username       = var.seed_admin_username
  email          = var.seed_admin_username
  email_verified = true
  enabled        = true
  first_name     = "Local"
  last_name      = "Admin"

  initial_password {
    value     = var.seed_admin_initial_password
    temporary = true
  }
}

resource "keycloak_user_roles" "seed_admin" {
  realm_id = keycloak_realm.ares.id
  user_id  = keycloak_user.seed_admin.id
  role_ids = [
    keycloak_role.free.id,
    keycloak_role.admin.id,
  ]
}

# Per-tier seed users for password login on prod. Emails must match
# var.email_allowlist_pattern or the user-profile validator rejects them.
resource "keycloak_user" "seed_free" {
  realm_id       = keycloak_realm.ares.id
  username       = "free@a.security"
  email          = "free@a.security"
  email_verified = true
  enabled        = true
  first_name     = "Seed"
  last_name      = "Free"

  initial_password {
    value     = data.aws_secretsmanager_secret_version.seed_user_password.secret_string
    temporary = false
  }
}

resource "keycloak_user_roles" "seed_free" {
  realm_id = keycloak_realm.ares.id
  user_id  = keycloak_user.seed_free.id
  role_ids = [keycloak_role.free.id]
}

resource "keycloak_user" "seed_premium" {
  realm_id       = keycloak_realm.ares.id
  username       = "premium@a.security"
  email          = "premium@a.security"
  email_verified = true
  enabled        = true
  first_name     = "Seed"
  last_name      = "Premium"

  initial_password {
    value     = data.aws_secretsmanager_secret_version.seed_user_password.secret_string
    temporary = false
  }
}

resource "keycloak_user_roles" "seed_premium" {
  realm_id = keycloak_realm.ares.id
  user_id  = keycloak_user.seed_premium.id
  role_ids = [
    keycloak_role.free.id,
    keycloak_role.premium.id,
  ]
}

resource "keycloak_user" "seed_tier_admin" {
  realm_id       = keycloak_realm.ares.id
  username       = "admin@a.security"
  email          = "admin@a.security"
  email_verified = true
  enabled        = true
  first_name     = "Seed"
  last_name      = "Admin"

  initial_password {
    value     = data.aws_secretsmanager_secret_version.seed_user_password.secret_string
    temporary = false
  }
}

resource "keycloak_user_roles" "seed_tier_admin" {
  realm_id = keycloak_realm.ares.id
  user_id  = keycloak_user.seed_tier_admin.id
  role_ids = [
    keycloak_role.free.id,
    keycloak_role.admin.id,
  ]
}

resource "keycloak_oidc_identity_provider" "google" {
  realm                         = keycloak_realm.ares.id
  alias                         = "google"
  display_name                  = "Google"
  provider_id                   = "google"
  authorization_url             = "https://accounts.google.com/o/oauth2/v2/auth"
  token_url                     = "https://oauth2.googleapis.com/token"
  client_id                     = local.google_oauth.client_id
  client_secret                 = local.google_oauth.client_secret
  default_scopes                = "openid email profile"
  trust_email                   = true
  sync_mode                     = "IMPORT"
  first_broker_login_flow_alias = keycloak_authentication_flow.first_broker_login.alias
}

resource "keycloak_oidc_identity_provider" "github" {
  realm                         = keycloak_realm.ares.id
  alias                         = "github"
  display_name                  = "GitHub"
  provider_id                   = "github"
  authorization_url             = "https://github.com/login/oauth/authorize"
  token_url                     = "https://github.com/login/oauth/access_token"
  client_id                     = local.github_oauth.client_id
  client_secret                 = local.github_oauth.client_secret
  default_scopes                = "user:email"
  trust_email                   = true
  sync_mode                     = "IMPORT"
  first_broker_login_flow_alias = keycloak_authentication_flow.first_broker_login.alias
}

# Same shape as Keycloak's built-in "first broker login" flow but
# without the Review Profile step. With Review Profile, a user with a
# bad-domain IDP email could type an allowed-domain address into the form
# and slip past user_profile validation.
resource "keycloak_authentication_flow" "first_broker_login" {
  realm_id    = keycloak_realm.ares.id
  alias       = "arena first broker login"
  description = "First-broker-login without the editable Review Profile step."
}

resource "keycloak_authentication_execution" "create_user_if_unique" {
  realm_id          = keycloak_realm.ares.id
  parent_flow_alias = keycloak_authentication_flow.first_broker_login.alias
  authenticator     = "idp-create-user-if-unique"
  requirement       = "ALTERNATIVE"
}

resource "keycloak_authentication_subflow" "handle_existing_account" {
  realm_id          = keycloak_realm.ares.id
  parent_flow_alias = keycloak_authentication_flow.first_broker_login.alias
  alias             = "arena handle existing account"
  requirement       = "ALTERNATIVE"
  depends_on        = [keycloak_authentication_execution.create_user_if_unique]
}

resource "keycloak_authentication_execution" "confirm_link" {
  realm_id          = keycloak_realm.ares.id
  parent_flow_alias = keycloak_authentication_subflow.handle_existing_account.alias
  authenticator     = "idp-confirm-link"
  requirement       = "REQUIRED"
}

resource "keycloak_authentication_subflow" "verify_options" {
  realm_id          = keycloak_realm.ares.id
  parent_flow_alias = keycloak_authentication_subflow.handle_existing_account.alias
  alias             = "arena account verification options"
  requirement       = "REQUIRED"
  depends_on        = [keycloak_authentication_execution.confirm_link]
}

resource "keycloak_authentication_execution" "verify_email" {
  realm_id          = keycloak_realm.ares.id
  parent_flow_alias = keycloak_authentication_subflow.verify_options.alias
  authenticator     = "idp-email-verification"
  requirement       = "ALTERNATIVE"
}

# Email gets a regex validator that fires at IDP first-broker-login —
# bad-domain users never get a Keycloak account.
resource "keycloak_realm_user_profile" "ares" {
  realm_id = keycloak_realm.ares.id

  attribute {
    name         = "username"
    display_name = "$${username}"
    permissions {
      view = ["admin", "user"]
      edit = ["admin"]
    }
  }

  attribute {
    name         = "email"
    display_name = "$${email}"

    validator {
      name = "email"
    }
    validator {
      name = "pattern"
      config = {
        "pattern"       = var.email_allowlist_pattern
        "error-message" = "Email domain is not allowed."
      }
    }

    required_for_roles = ["user"]
    permissions {
      view = ["admin", "user"]
      edit = ["admin", "user"]
    }
  }

  attribute {
    name         = "firstName"
    display_name = "$${firstName}"
    permissions {
      view = ["admin", "user"]
      edit = ["admin", "user"]
    }
  }

  attribute {
    name         = "lastName"
    display_name = "$${lastName}"
    permissions {
      view = ["admin", "user"]
      edit = ["admin", "user"]
    }
  }
}

output "realm_issuer" {
  value       = "${data.terraform_remote_state.platform.outputs.url}/auth/realms/${keycloak_realm.ares.realm}"
  description = "OIDC issuer URL. Matches what Keycloak stamps into JWTs."
}

output "client_id" {
  value = keycloak_openid_client.web.client_id
}

output "cli_client_id" {
  value       = keycloak_openid_client.cli.client_id
  description = "Public client id the ARENA CLI authenticates with (ARENA_OIDC_CLIENT_ID)."
}

output "oidc_audience" {
  value       = keycloak_openid_audience_protocol_mapper.api_audience["cli"].included_custom_audience
  description = "Audience stamped into access tokens. Pass the SAME value to the platform API via OIDC_AUDIENCE (root var.oidc_audience)."
}
