import { D1ScimExternalIdStore } from "../../src";
import { createTestD1, frameworkSchema } from "../d1-engine.js";
import { now } from "../helpers";

describe("D1ScimExternalIdStore", () => {
  it("claims unique tenant-scoped external ids and releases only the owning user", async () => {
    const d1 = createTestD1({ schema: frameworkSchema() });
    const store = new D1ScimExternalIdStore(d1.database);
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

    await store.release({ tenantId: "acme", externalId: "external-1", userId: "a" });
    await expect(store.claim({
      tenantId: "acme",
      externalId: "external-1",
      userId: "b",
      createdAt: now
    })).resolves.toMatchObject({ claimed: true, record: { userId: "b" } });
  });
});
