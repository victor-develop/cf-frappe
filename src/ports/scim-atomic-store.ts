import type { DomainEvent } from "../core/types.js";
import type { EventAppendBatchEntry } from "./event-store.js";
import type { ScimTokenRecord } from "./scim-token-store.js";

export type ScimAtomicOperation =
  | {
      readonly kind: "ScimExternalIdClaim";
      readonly tenantId: string;
      readonly externalId: string;
      readonly userId: string;
      readonly createdAt: string;
    }
  | {
      readonly kind: "ScimExternalIdRelease";
      readonly tenantId: string;
      readonly externalId: string;
      readonly userId: string;
    }
  | {
      readonly kind: "ScimTokenPut";
      readonly record: ScimTokenRecord;
    }
  | {
      readonly kind: "ScimTokenRevoke";
      readonly tenantId: string;
      readonly tokenId: string;
      readonly revokedAt: string;
    };

export interface ScimAtomicCommit {
  readonly events: readonly EventAppendBatchEntry[];
  readonly operations: readonly ScimAtomicOperation[];
}

export interface ScimAtomicStore {
  commit(commit: ScimAtomicCommit): Promise<readonly DomainEvent[]>;
}
