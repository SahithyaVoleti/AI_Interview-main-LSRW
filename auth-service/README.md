# auth-service

Auth and user API service (`:5002`).

Owned route prefixes:
- `/api/auth/*`
- `/api/user/*`

This service is split into its own deployable folder and currently proxies to `MONOLITH_API_URL` to preserve exact behavior during migration.
