import { conflict } from "../../core/errors.js";
import type { DomainEvent } from "../../core/types.js";
import type { ScimAtomicCommit, ScimAtomicStore } from "../../ports/scim-atomic-store.js";
import { insertEventStatements, sequenceEvents } from "./event-writer.js";
import { isD1ConstraintError } from "./constraint-error.js";
import { D1_SCIM_EXTERNAL_IDS_TABLE, D1_SCIM_TOKENS_TABLE } from "./tables.js";

export class D1ScimAtomicStore implements ScimAtomicStore {
  constructor(private readonly db: D1Database) {}

  async commit(commit: ScimAtomicCommit): Promise<readonly DomainEvent[]> {
    const saved = savedEvents(commit.events);
    try {
      await this.db.batch([
        ...insertEventStatements(this.db, saved),
        ...this.rowStatements(commit.operations)
      ]);
    } catch (error) {
      if (isD1ConstraintError(error)) {
        throw conflict("SCIM externalId changed while committing");
      }
      throw error;
    }
    return saved;
  }

  private rowStatements(operations: ScimAtomicCommit["operations"]): readonly D1PreparedStatement[] {
    return operations.map((operation) => {
      switch (operation.kind) {
        case "ScimExternalIdClaim":
          return this.db
            .prepare(
              `INSERT INTO ${D1_SCIM_EXTERNAL_IDS_TABLE}
               (tenant_id, external_id, user_id, created_at)
               VALUES (?, ?, ?, ?)`
            )
            .bind(operation.tenantId, operation.externalId, operation.userId, operation.createdAt);
        case "ScimExternalIdRelease":
          return this.db
            .prepare(
              `DELETE FROM ${D1_SCIM_EXTERNAL_IDS_TABLE}
               WHERE tenant_id = ? AND external_id = ? AND user_id = ?`
            )
            .bind(operation.tenantId, operation.externalId, operation.userId);
        case "ScimTokenPut":
          return this.db
            .prepare(
              `INSERT INTO ${D1_SCIM_TOKENS_TABLE}
               (tenant_id, token_id, token_hash, name, created_at, expires_at, revoked_at, last_used_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(token_id) DO UPDATE SET
                 token_hash = excluded.token_hash,
                 name = excluded.name,
                 expires_at = excluded.expires_at,
                 revoked_at = excluded.revoked_at,
                 last_used_at = excluded.last_used_at`
            )
            .bind(
              operation.record.tenantId,
              operation.record.tokenId,
              operation.record.tokenHash,
              operation.record.name,
              operation.record.createdAt,
              operation.record.expiresAt ?? null,
              operation.record.revokedAt ?? null,
              operation.record.lastUsedAt ?? null
            );
        case "ScimTokenRevoke":
          return this.db
            .prepare(
              `UPDATE ${D1_SCIM_TOKENS_TABLE}
               SET revoked_at = COALESCE(revoked_at, ?)
               WHERE tenant_id = ? AND token_id = ?`
            )
            .bind(operation.revokedAt, operation.tenantId, operation.tokenId);
      }
    });
  }
}

function savedEvents(entries: ScimAtomicCommit["events"]): readonly DomainEvent[] {
  return entries.flatMap((entry) => sequenceEvents(entry.expectedVersion, entry.events));
}
