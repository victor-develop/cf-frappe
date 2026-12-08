import type { DomainEvent } from "../../core/types.js";
import type { EventBatchStore } from "../../ports/event-store.js";
import type { ScimAtomicCommit, ScimAtomicStore } from "../../ports/scim-atomic-store.js";
import type { ScimExternalIdStore } from "../../ports/scim-external-id-store.js";
import type { ScimTokenStore } from "../../ports/scim-token-store.js";

export class InMemoryScimAtomicStore implements ScimAtomicStore {
  constructor(
    private readonly events: EventBatchStore,
    private readonly externalIds: ScimExternalIdStore,
    private readonly tokens: ScimTokenStore
  ) {}

  async commit(commit: ScimAtomicCommit): Promise<readonly DomainEvent[]> {
    const saved = await this.events.appendBatch(commit.events);
    for (const operation of commit.operations) {
      await this.apply(operation);
    }
    return saved;
  }

  private async apply(operation: ScimAtomicCommit["operations"][number]): Promise<void> {
    switch (operation.kind) {
      case "ScimExternalIdClaim":
        await this.externalIds.claim(operation);
        break;
      case "ScimExternalIdRelease":
        await this.externalIds.release(operation);
        break;
      case "ScimTokenPut":
        await this.tokens.put(operation.record);
        break;
      case "ScimTokenRevoke":
        await this.tokens.revoke({
          tenantId: operation.tenantId,
          tokenId: operation.tokenId,
          revokedAt: operation.revokedAt
        });
        break;
    }
  }
}
