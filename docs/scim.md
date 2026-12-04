# SCIM 2.0 provisioning

cf-frappe has an SCIM 2.0 provisioning layer for enterprise identity providers; external Entra/Okta compatibility validation is still a prerequisite for declaring that acceptance criterion complete. The IdP remains responsible for credential verification and credential policy; SCIM is the provisioning boundary that creates, updates, disables, and re-enables the event-sourced account that cf-frappe already owns.

## API surface

Mount `createScimApi` at the root of a Worker route. The resource base is `/scim/v2`:

- `GET /scim/v2/ServiceProviderConfig`
- `GET /scim/v2/ResourceTypes`
- `GET /scim/v2/Schemas`
- `POST`, `GET`, `GET /Users/:id`, `PUT`, `PATCH`, and `DELETE` under `/scim/v2/Users`
- `POST`, `GET`, `GET /Groups/:id`, `PUT`, `PATCH`, and `DELETE` under `/scim/v2/Groups`

SCIM Users map to `UserAccountService.syncProvider`, role changes to `changeRoles`, enablement to `enable` / `disable`, and SCIM Groups map to the event-sourced role catalog. Writes do not update user state directly.

SCIM group-to-role mappings are event-sourced in `ScimGroupMappingService`. A group's `displayName` is stable for the `groupId`; the IdP can override the target roles with the standards-conformant extension schema `urn:cf-frappe:params:scim:schemas:extension:2.0:GroupRoles` and its `cfFrappeRoles` attribute. Group resources list both the core Group schema and this extension in `schemas`, and `ResourceTypes/Group` declares the extension with `schemaExtensions`. Every mapped role must already exist and be enabled in the tenant role catalog, so an SCIM group cannot silently invent authorization state.

SCIM external IDs are claimed in a tenant-scoped mapping table with a primary key on `(tenant_id, external_id)`, so concurrent creates for different users cannot both claim the same external ID. The SCIM provider link uses a stable internal subject; the SCIM externalId is an optional, separately persisted attribute.

## Tokens

Issue and revoke SCIM bearer tokens through the admin API:

```http
POST /api/scim/tokens
POST /api/scim/tokens/:tokenId/revoke
GET  /api/scim/tokens?tenant=acme
```

An issued token is returned once. D1 stores only its hash; token IDs and secrets are random and the token verifier looks up a token by ID before checking its hash. The active-token touch is conditional on `revoked_at IS NULL` and an unexpired `expires_at`. Token issue and revoke lifecycle events are appended to an event stream; concurrent audit appends retry on version conflicts. There is still a short in-flight window between successful token verification and the eventual domain write; a concurrent revoke can win only after that request has passed verification.

## Deprovisioning is not deletion

`DELETE /Users/:id` maps to `UserAccountDisabled`. It does not erase history, roles, provider links, permissions, or the account's audit trail. The next version check rejects an existing signed session immediately. To remove data beyond the retained event history, a separately authorized data-retention or migration process must do so; the provisioning API never performs a hard delete.

## Idempotency

Single-user SCIM PUT, PATCH, provider-sync, enable, disable, and role writes are translated to domain commands. Replaying the same request after it has already applied the same state reaches a no-op decision and appends no duplicate state event. Group create retries with the same `displayName` return the existing mapping without a second event. Membership changes across multiple users are committed in a single event batch after validating every target user and resulting role set; a concurrent stream conflict fails the entire batch.

The externalId mapping row and the account event append are currently separate writes; a future transaction/outbox should make replacement fully atomic. Similarly, token rows and token audit events are separate writes today. Group mapping metadata can commit before a concurrent membership batch fails, but the multi-user role changes themselves are atomic. These are tracked follow-ups rather than completed transactional guarantees.
