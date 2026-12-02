export interface ScimExternalIdRecord {
  readonly tenantId: string;
  readonly externalId: string;
  readonly userId: string;
  readonly createdAt: string;
}

export interface ScimExternalIdClaim {
  readonly claimed: boolean;
  readonly record: ScimExternalIdRecord;
}

export interface ScimExternalIdStore {
  claim(options: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly userId: string;
    readonly createdAt: string;
  }): Promise<ScimExternalIdClaim>;
  resolve(options: {
    readonly tenantId: string;
    readonly externalId: string;
  }): Promise<ScimExternalIdRecord | undefined>;
  release(options: {
    readonly tenantId: string;
    readonly externalId: string;
    readonly userId: string;
  }): Promise<void>;
}
