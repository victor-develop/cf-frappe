import type {
  ScimExternalIdClaim,
  ScimExternalIdRecord,
  ScimExternalIdStore
} from "../../ports/scim-external-id-store.js";
import { D1_SCIM_EXTERNAL_IDS_TABLE } from "./tables.js";

interface ScimExternalIdRow {
  readonly tenant_id: string;
  readonly external_id: string;
  readonly user_id: string;
  readonly created_at: string;
}

export class D1ScimExternalIdStore implements ScimExternalIdStore {
  constructor(private readonly db: D1Database) {}

  async claim(options: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly userId: string;
    readonly createdAt: string;
  }): Promise<ScimExternalIdClaim> {
    const inserted = await this.db
      .prepare(
        `INSERT INTO ${D1_SCIM_EXTERNAL_IDS_TABLE}
         (tenant_id, external_id, user_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id, external_id) DO NOTHING`
      )
      .bind(options.tenantId, options.externalId, options.userId, options.createdAt)
      .run();
    if (Number(inserted.meta?.changes ?? 0) === 1) {
      return { claimed: true, record: { ...options } };
    }
    const existing = await this.resolve(options);
    if (existing === undefined) {
      throw new Error(`SCIM externalId '${options.externalId}' could not be claimed`);
    }
    return { claimed: existing.userId === options.userId, record: existing };
  }

  async resolve(options: {
    readonly tenantId: string;
    readonly externalId: string;
  }): Promise<ScimExternalIdRecord | undefined> {
    const row = await this.db
      .prepare(
        `SELECT tenant_id, external_id, user_id, created_at
         FROM ${D1_SCIM_EXTERNAL_IDS_TABLE}
         WHERE tenant_id = ? AND external_id = ?`
      )
      .bind(options.tenantId, options.externalId)
      .first<ScimExternalIdRow>();
    return row === null || row === undefined ? undefined : recordFromRow(row);
  }

  async release(options: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly userId: string;
  }): Promise<void> {
    await this.db
      .prepare(
        `DELETE FROM ${D1_SCIM_EXTERNAL_IDS_TABLE}
         WHERE tenant_id = ? AND external_id = ? AND user_id = ?`
      )
      .bind(options.tenantId, options.externalId, options.userId)
      .run();
  }
}

function recordFromRow(row: ScimExternalIdRow): ScimExternalIdRecord {
  return {
    tenantId: row.tenant_id,
    externalId: row.external_id,
    userId: row.user_id,
    createdAt: row.created_at
  };
}
