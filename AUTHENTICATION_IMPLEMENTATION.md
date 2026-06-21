# Authentication Implementation

This document explains the authentication flow described for the candidate onboarding and request gateway stack.

The implementation uses three related mechanisms:

1. candidate password verification
2. JWT Bearer token issuance and verification
3. API key enforcement through the request gateway

In simple terms:

- candidate passwords are stored as a SHA-256 hash
- authenticated users receive a JWT access token
- the frontend sends both:
  - `Authorization: Bearer <token>`
  - `x-api-key: <api-key>`

---

## 1. Candidate registration

When a candidate registers, the password is hashed before being stored.

Source flow:

- `phase2-candidate-onboarding.service.ts`

Meaning:

- the password is never stored directly
- it is converted into a SHA-256 hash
- the resulting hash is saved in the database as `passwordHash`

---

## 2. Candidate login

During candidate login, the backend:

1. loads the candidate by email
2. checks whether a password hash exists
3. hashes the submitted password
4. compares it with the stored hash
5. issues a JWT if the password matches

Source flow:

- `routes.ts`
- candidate lookup by email
- password hash comparison with `sha256(payload.password)`
- access token issuance through `issueCandidateAccessToken(candidate.email)`

Meaning:

- authentication is based on email plus password verification
- the submitted password is hashed and compared with the stored SHA-256 value
- on success, the backend issues a candidate access token

---

## 3. JWT token issuance

After successful login, the backend issues a candidate access token.

Source flow:

- `routes.ts`
- `issueCandidateAccessToken(email)`
- `POST /auth/token`

JWT contents:

- `sub`: user identity
- `roles`: authorization role list
- expiry: `12h`

Meaning:

- candidate login returns a JWT when `JWT_SECRET` is configured correctly
- the token identifies the subject and role for downstream authorization
- the same signing configuration is also used by the generic token endpoint

---

## 4. JWT verification middleware

Incoming Bearer tokens are validated in middleware.

Source flow:

- `auth.middleware.ts`
- `requireJwtIfEnabled(req, res, next)`

Behavior:

1. checks whether JWT auth is enabled
2. skips validation for `/auth/token`
3. reads the `Authorization` header
4. requires the `Bearer` scheme
5. verifies the token using `JWT_SECRET`
6. attaches decoded claims to `req.auth`

Meaning:

- if JWT auth is enabled, protected routes require a valid Bearer token
- invalid, missing, or unverifiable tokens are rejected before route logic runs

---

## 5. Frontend request authentication

The frontend attaches both the API key and JWT token when calling the backend.

Source flow:

- `apiClient.ts`

Headers sent by the client:

- `x-api-key`
- `x-tenant-id`
- `Authorization: Bearer <jwt>`

Meaning:

- the API key is used for gateway-level access control
- the JWT represents the authenticated user context
- the tenant header carries tenant scoping for multi-tenant requests

---

## 6. End-to-end flow summary

The complete authentication flow is:

1. register candidate
2. hash password with SHA-256
3. login candidate
4. hash submitted password and compare with stored hash
5. issue JWT
6. validate JWT on protected routes
7. send API key plus JWT from the frontend

So the backend is protected by both:

- gateway-style API key enforcement
- token-based user authentication and authorization

---

## 7. Security note

The current password storage approach uses plain SHA-256. While it works functionally, it is not ideal for production-grade password security.

Safer production alternatives include:

- `bcrypt`
- `argon2`

These are designed specifically for password hashing and provide stronger protection than plain SHA-256.
