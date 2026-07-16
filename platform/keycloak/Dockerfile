# Custom Keycloak image: the stock upstream server with the ARENA login theme
# baked in. Built/pushed to ECR by .github/workflows/deploy.yml and run by the
# keycloak ECS task (modules/platform/services/main.tf).
#
# Themes are read at runtime, so no `kc.sh build`/`--optimized` step is needed;
# the base entrypoint stays intact and the ECS task keeps `command = ["start"]`.
#
# Build context is platform/keycloak (so `themes/arena` resolves).
FROM quay.io/keycloak/keycloak:26.0
COPY themes/arena /opt/keycloak/themes/arena
COPY themes/arena-local /opt/keycloak/themes/arena-local
COPY themes/ares /opt/keycloak/themes/ares
COPY themes/ares-local /opt/keycloak/themes/ares-local
