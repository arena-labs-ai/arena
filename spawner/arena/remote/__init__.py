"""Remote-spawn client for the ARENA CLI.

Stdlib-only (no `claude-agent-sdk`/`boto3`/`logfire`): authenticates against the
hosted Keycloak, then drives the hosted platform API to create, build, and poll
a lab. Kept import-light so the installed `arena` CLI runs without the local build stack.
"""
