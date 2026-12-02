import type {
  ScimExternalIdClaim,
  ScimExternalIdRecord,
  ScimExternalIdStore
} from "../../ports/scim-external-id-store.js";

export class InMemoryScimExternalIdStore implements ScimExternalIdStore {
  private readonly records = new Map<string, ScimExternalIdRecord>();

  async claim(options: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly userId: string;
    readonly createdAt: string;
  }): Promise<ScimExternalIdClaim> {
    const key = recordKey(options.tenantId, options.externalId);
    const existing = this.records.get(key);
    if (existing !== undefined) {
      return { claimed: existing.userId === options.userId, record: { ...existing } };
    }
    const record: ScimExternalIdRecord = { ...options };
    this.records.set(key, record);
    return { claimed: true, record };
  }

  async resolve(options: {
    readonly tenantId: string;
    readonly externalId: string;
  }): Promise<ScimExternalIdRecord | undefined> {
    const record = this.records.get(recordKey(options.tenantId, options.externalId));
    return record === undefined ? undefined : { ...record };
  }

  async release(options: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly userId: string;
  }): Promise<void> {
    const key = recordKey(options.tenantId, options.externalId);
    const record = this.records.get(key);
    if (record !== undefined && record.userId === options.userId) {
      this.records.delete(key);
    }
  }
}

function recordKey(tenantId: string, externalId: string): string {
  return `${tenantId}\0${externalId}`;
}
