import { InMemoryScimExternalIdStore } from "../../src";
import { now } from "../helpers";

describe("InMemoryScimExternalIdStore", () => {
  it("claims unique tenant-scoped external ids and releases only the owning user", async () => {
    const store = new InMemoryScimExternalIdStore();
    await expect(store.claim({
      tenantId: "acme",
      externalId: "external-1",
      userId: "a",
      createdAt: now
    })).resolves.toMatchObject({ claimed: true, record: { userId: "a" } });
    await expect(store.claim({
      tenantId: "acme",
      externalId: "external-1",
      userId: "b",
      createdAt: now
    })).resolves.toMatchObject({ claimed: false, record: { userId: "a" } });
    await expect(store.claim({
      tenantId: "other",
      externalId: "external-1",
      userId: "b",
      createdAt: now
    })).resolves.toMatchObject({ claimed: true, record: { userId: "b" } });

    await store.release({ tenantId: "acme", externalId: "external-1", userId: "b" });
    await expect(store.claim({
      tenantId: "acme",
      externalId: "external-1",
      userId: "b",
      createdAt: now
    })).resolves.toMatchObject({ claimed: false, record: { userId: "a" } });

    await store.release({ tenantId: "acme", externalId: "external-1", userId: "a" });
    await expect(store.claim({
      tenantId: "acme",
      externalId: "external-1",
      userId: "b",
      createdAt: now
    })).resolves.toMatchObject({ claimed: true, record: { userId: "b" } });
  });
});
