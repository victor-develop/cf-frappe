import {
  InMemoryScimTokenStore,
  InMemoryScimExternalIdStore,
  InMemoryScimAtomicStore,
  RoleCatalogUserRoleValidator,
  RoleService,
  ScimGroupMappingService,
  ScimService,
  ScimTokenService,
  SYSTEM_MANAGER_ROLE,
  UserAccountService,
  createScimApi,
  deterministicIds,
  fixedClock,
  unsafeHeaderActorResolver,
  userAccountsStream,
  scimGroupMappingsStream,
  roleCatalogStream,
  scimTokenAuditStream,
  SCIM_GROUP_ROLES_EXTENSION_SCHEMA,
  type ActorResolver,
  type PasswordHasher
} from "../../src";
import { createServices, now } from "../helpers";

const adminHeaders = {
  "content-type": "application/json",
  "x-cf-frappe-user": "admin@example.com",
  "x-cf-frappe-roles": SYSTEM_MANAGER_ROLE,
  "x-cf-frappe-tenant": "acme"
};

describe("scim api", () => {
  it("issues tenant bearer tokens, provisions users idempotently, and maps groups", async () => {
    const { app, services, userAccounts } = await makeScimApp();
    const issued = await app.request("/api/scim/tokens", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ name: "Okta", expiresInSeconds: 60 })
    });
    expect(issued.status).toBe(201);
    const issueResult = (await issued.json()) as { data: { token: string; record: Record<string, unknown> } };
    expect(issueResult.data.record).not.toHaveProperty("tokenHash");
    const headers = { authorization: `Bearer ${issueResult.data.token}`, "content-type": "application/json" };

    const unauthorized = await app.request("/scim/v2/Users", { headers: { "content-type": "application/json" } });
    expect(unauthorized.status).toBe(403);
    await expect(unauthorized.json()).resolves.toMatchObject({
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      status: "403"
    });

    for (const request of [
      { method: "POST", url: "/api/scim/tokens", body: JSON.stringify({ name: "Escalate" }) },
      { method: "GET", url: "/api/scim/tokens" },
      { method: "POST", url: "/api/scim/tokens/scim_token-1/revoke" }
    ] as const) {
      const denied = await app.request(request.url, {
        method: request.method,
        headers,
        ...(request.body === undefined ? {} : { body: request.body })
      });
      expect(denied.status).toBe(403);
    }

    const created = await app.request("/scim/v2/Users", {
      method: "POST",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: "ada@example.com",
        externalId: "ada-id",
        emails: [{ value: "ADA@example.com", primary: true }],
        roles: [{ value: "User" }]
      })
    });
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: "ada@example.com",
      userName: "ada@example.com",
      externalId: "ada-id",
      emails: [{ value: "ada@example.com", primary: true }],
      roles: ["User"],
      active: true,
      meta: { resourceType: "User" }
    });

    const adminActor = {
      id: "admin@example.com",
      roles: [SYSTEM_MANAGER_ROLE],
      tenantId: "acme"
    };
    await userAccounts.create({
      actor: adminActor,
      userId: "session@example.com",
      password: "secret-123",
      roles: ["User"],
      tenantId: "acme"
    });
    const authenticated = await userAccounts.authenticateAccount({
      userId: "session@example.com",
      password: "secret-123",
      tenantId: "acme"
    });
    await expect(
      userAccounts.resolveSessionActor(authenticated.actor, authenticated.account.version)
    ).resolves.toMatchObject({ id: "session@example.com" });

    const deprovisioned = await app.request("/scim/v2/Users/session@example.com", {
      method: "DELETE",
      headers
    });
    expect(deprovisioned.status).toBe(204);
    await expect(
      userAccounts.resolveSessionActor(authenticated.actor, authenticated.account.version)
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const replacement = {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: "ada@example.com",
      externalId: "ada-id",
      emails: [{ value: "ada@example.com" }],
      roles: [{ value: "User" }, { value: "Task Manager" }],
      active: false
    };
    const replaced = await app.request("/scim/v2/Users/ada@example.com", {
      method: "PUT",
      headers,
      body: JSON.stringify(replacement)
    });
    expect(replaced.status).toBe(200);
    await expect(replaced.json()).resolves.toMatchObject({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: "ada@example.com",
      emails: [{ value: "ada@example.com", primary: true }],
      roles: ["Task Manager", "User"],
      active: false
    });
    const streamBeforeReplay = await services.events.readStream(userAccountsStream("acme", "ada@example.com"));
    expect(streamBeforeReplay.filter((event) => event.payload.kind === "UserAccountDisabled")).toHaveLength(1);

    const replay = await app.request("/scim/v2/Users/ada@example.com", {
      method: "PUT",
      headers,
      body: JSON.stringify(replacement)
    });
    expect(replay.status).toBe(200);
    const streamAfterReplay = await services.events.readStream(userAccountsStream("acme", "ada@example.com"));
    expect(streamAfterReplay.filter((event) => event.payload.kind === "UserAccountDisabled")).toHaveLength(1);

    const patched = await app.request("/scim/v2/Users/ada@example.com", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [
          { op: "replace", path: "active", value: true },
          { op: "add", path: "roles", value: [{ value: "Task Manager" }] },
          { op: "remove", path: "roles", value: [{ value: "User" }] },
          { op: "replace", path: "roles", value: [{ value: "User" }] }
        ]
      })
    });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toMatchObject({ roles: ["User"], active: true });

    const removedExternalId = await app.request("/scim/v2/Users/ada@example.com", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "remove", path: "externalId" }]
      })
    });
    expect(removedExternalId.status).toBe(200);
    await expect(removedExternalId.json()).resolves.not.toHaveProperty("externalId");

    const removeAllRoles = await app.request("/scim/v2/Users/ada@example.com", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "remove", path: "roles" }]
      })
    });
    expect(removeAllRoles.status).toBe(400);

    const group = await app.request("/scim/v2/Groups", {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "Engineering", description: "IdP Engineering" })
    });
    expect(group.status).toBe(201);
    await expect(group.json()).resolves.toMatchObject({
      schemas: [
        "urn:ietf:params:scim:schemas:core:2.0:Group",
        SCIM_GROUP_ROLES_EXTENSION_SCHEMA
      ],
      id: "group:Engineering",
      displayName: "Engineering",
      roles: ["Engineering"],
      members: []
    });
    const mappingEventsAfterCreate = await services.events.readStream(scimGroupMappingsStream("acme"));
    expect(mappingEventsAfterCreate).toHaveLength(1);

    const groupReplay = await app.request("/scim/v2/Groups", {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "Engineering", description: "IdP Engineering" })
    });
    expect(groupReplay.status).toBe(201);
    const mappingEventsAfterReplay = await services.events.readStream(scimGroupMappingsStream("acme"));
    expect(mappingEventsAfterReplay).toHaveLength(1);
    await expect(groupReplay.json()).resolves.toMatchObject({ id: "group:Engineering" });

    const noOpMappingUpdate = await app.request("/scim/v2/Groups/group%3AEngineering", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "replace", path: "description", value: "IdP Engineering" }]
      })
    });
    expect(noOpMappingUpdate.status).toBe(200);
    expect(await services.events.readStream(scimGroupMappingsStream("acme"))).toHaveLength(1);

    const crossTenantCreate = await app.request("/scim/v2/Groups?tenant=other", {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "CrossTenant" })
    });
    expect(crossTenantCreate.status).toBe(403);
    const crossTenantDelete = await app.request("/scim/v2/Groups/group%3AEngineering?tenant=other", {
      method: "DELETE",
      headers
    });
    expect(crossTenantDelete.status).toBe(403);
    await expect(services.events.readStream(scimGroupMappingsStream("other"))).resolves.toHaveLength(0);

    const membersAdded = await app.request("/scim/v2/Groups/group%3AEngineering", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "add", path: "members", value: [{ value: "ada@example.com" }] }]
      })
    });
    expect(membersAdded.status).toBe(200);
    const userAfterMembership = await app.request("/scim/v2/Users/ada@example.com", { headers });
    await expect(userAfterMembership.json()).resolves.toMatchObject({ roles: ["Engineering", "User"] });
    const groupAfterMembership = await app.request("/scim/v2/Groups/group%3AEngineering", { headers });
    await expect(groupAfterMembership.json()).resolves.toMatchObject({
      members: [{ value: "ada@example.com", display: "ada@example.com" }]
    });

    const membersRemoved = await app.request("/scim/v2/Groups/group%3AEngineering", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "remove", path: "members[value eq \"ada@example.com\"]" }]
      })
    });
    expect(membersRemoved.status).toBe(200);
    const userAfterRemoval = await app.request("/scim/v2/Users/ada@example.com", { headers });
    await expect(userAfterRemoval.json()).resolves.toMatchObject({ roles: ["User"] });
    const groupAfterRemoval = await app.request("/scim/v2/Groups/group%3AEngineering", { headers });
    await expect(groupAfterRemoval.json()).resolves.toMatchObject({ members: [] });

    const discovery = await app.request("/scim/v2/ServiceProviderConfig", { headers });
    expect(discovery.status).toBe(200);
    await expect(discovery.json()).resolves.toMatchObject({ authenticationSchemes: [{ type: "httpbearertoken" }] });

    const revoked = await app.request("/api/scim/tokens/scim_token-1/revoke", {
      method: "POST",
      headers: adminHeaders
    });
    expect(revoked.status).toBe(200);
    const afterRevocation = await app.request("/scim/v2/Users", { headers });
    expect(afterRevocation.status).toBe(403);
    await expect(afterRevocation.json()).resolves.toMatchObject({ status: "403" });

    const tokenAudit = await services.events.readStream(scimTokenAuditStream("acme"));
    expect(tokenAudit.map((event) => event.payload.kind)).toEqual([
      "ScimTokenIssued",
      "ScimTokenRevoked"
    ]);
  });

  it("replaces external ids, clears emails, creates groups with members, and returns stable locations", async () => {
    const { app, services } = await makeScimApp();
    const token = await issueToken(app);
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    await app.request("/scim/v2/Users", {
      method: "POST",
      headers,
      body: JSON.stringify({
        userName: "replace@example.com",
        externalId: "old-id",
        emails: [{ value: "replace@example.com" }]
      })
    });
    const replacedExternalId = await app.request("/scim/v2/Users/replace@example.com", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "replace", path: "externalId", value: "new-id" }]
      })
    });
    expect(replacedExternalId.status).toBe(200);
    const byNewExternalId = await app.request("/scim/v2/Users/new-id", { headers });
    expect(byNewExternalId.status).toBe(200);
    await expect(byNewExternalId.json()).resolves.toMatchObject({ id: "replace@example.com", externalId: "new-id" });
    const byOldExternalId = await app.request("/scim/v2/Users/old-id", { headers });
    expect(byOldExternalId.status).toBe(404);

    const removedEmail = await app.request("/scim/v2/Users/replace@example.com", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "remove", path: "emails" }]
      })
    });
    expect(removedEmail.status).toBe(200);
    await expect(removedEmail.json()).resolves.not.toHaveProperty("emails");

    const groupWithMembers = await app.request("/scim/v2/Groups", {
      method: "POST",
      headers,
      body: JSON.stringify({
        displayName: "Task Members",
        cfFrappeRoles: ["Task Manager"],
        members: [{ value: "replace@example.com" }]
      })
    });
    expect(groupWithMembers.status).toBe(201);
    const groupWithMembersBody = (await groupWithMembers.clone().json()) as { id: string; members?: unknown[] };
    expect(groupWithMembersBody.id).toBe("group:Task Members");
    expect(groupWithMembersBody.members).toEqual([{ value: "replace@example.com" }]);
    const meta = ((await groupWithMembers.clone().json()) as { meta: { location: string } }).meta;
    expect(meta.location).toContain("/scim/v2/Groups/group%3ATask%20Members");

    const groupUser = await app.request("/scim/v2/Users/replace@example.com", { headers });
    await expect(groupUser.json()).resolves.toMatchObject({ roles: ["Task Manager", "User"] });
    expect(services.events.readStream(scimGroupMappingsStream("acme"))).resolves.toHaveLength(1);
  });

  it("declares group role mappings as a standards-conformant SCIM extension", async () => {
    const { app } = await makeScimApp();
    const token = await issueToken(app);
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const resourceType = await app.request("/scim/v2/ResourceTypes/Group", { headers });
    expect(resourceType.status).toBe(200);
    await expect(resourceType.json()).resolves.toMatchObject({
      schemaExtensions: [
        {
          schema: SCIM_GROUP_ROLES_EXTENSION_SCHEMA,
          required: false
        }
      ]
    });

    const schema = await app.request(`/scim/v2/Schemas/${encodeURIComponent(SCIM_GROUP_ROLES_EXTENSION_SCHEMA)}`, { headers });
    expect(schema.status).toBe(200);
    await expect(schema.json()).resolves.toMatchObject({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
      id: SCIM_GROUP_ROLES_EXTENSION_SCHEMA,
      attributes: [
        {
          name: "cfFrappeRoles",
          type: "string",
          multiValued: true
        }
      ]
    });

    const group = await app.request("/scim/v2/Groups", {
      method: "POST",
      headers,
      body: JSON.stringify({
        displayName: "Extension Group",
        cfFrappeRoles: ["Task Manager"]
      })
    });
    expect(group.status).toBe(201);
    await expect(group.json()).resolves.toMatchObject({
      schemas: [
        "urn:ietf:params:scim:schemas:core:2.0:Group",
        SCIM_GROUP_ROLES_EXTENSION_SCHEMA
      ],
      roles: ["Task Manager"]
    });
  });

  it("validates roles, resolves external ids, rejects conflicts, filters, and paginates users", async () => {
    const { app } = await makeScimApp();
    const token = await issueToken(app);
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const createUsers = async (userName: string, externalId: string) => {
      await app.request("/scim/v2/Users", {
        method: "POST",
        headers,
        body: JSON.stringify({ userName, externalId })
      });
    };
    const invalidRole = await app.request("/scim/v2/Users", {
      method: "POST",
      headers,
      body: JSON.stringify({ userName: "missing-role@example.com", externalId: "missing-role", roles: [{ value: "Missing" }] })
    });
    expect(invalidRole.status).toBe(422);
    await expect(invalidRole.json()).resolves.toMatchObject({
      status: "422",
      detail: "Validation failed"
    });

    await createUsers("ada@example.com", "ada-id");
    await createUsers("grace@example.com", "grace-id");
    await createUsers("bob@example.com", "bob-id");

    const duplicateUser = await app.request("/scim/v2/Users", {
      method: "POST",
      headers,
      body: JSON.stringify({ userName: "ada@example.com", externalId: "another-ada" })
    });
    expect(duplicateUser.status).toBe(409);
    const duplicateExternalId = await app.request("/scim/v2/Users", {
      method: "POST",
      headers,
      body: JSON.stringify({ userName: "duplicate@example.com", externalId: "ada-id" })
    });
    expect(duplicateExternalId.status).toBe(409);

    const conflictingExternalId = await app.request("/scim/v2/Users/ada@example.com", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:PatchOp"],
        Operations: [{ op: "replace", path: "externalId", value: "bob-id" }]
      })
    });
    expect(conflictingExternalId.status).toBe(409);

    const byExternalId = await app.request("/scim/v2/Users/grace-id", { headers });
    expect(byExternalId.status).toBe(200);
    await expect(byExternalId.json()).resolves.toMatchObject({
      id: "grace@example.com",
      userName: "grace@example.com",
      externalId: "grace-id"
    });

    const filtered = await app.request("/scim/v2/Users?filter=externalId%20eq%20%22grace-id%22", { headers });
    expect(filtered.status).toBe(200);
    await expect(filtered.json()).resolves.toMatchObject({
      totalResults: 1,
      Resources: [{ userName: "grace@example.com", externalId: "grace-id" }]
    });

    const unsupportedFilter = await app.request("/scim/v2/Users?filter=unknown%20eq%20%22x%22", { headers });
    expect(unsupportedFilter.status).toBe(400);

    const paged = await app.request("/scim/v2/Users?startIndex=2&count=1", { headers });
    expect(paged.status).toBe(200);
    await expect(paged.json()).resolves.toMatchObject({
      totalResults: 3,
      startIndex: 2,
      itemsPerPage: 1,
      Resources: [{ userName: "bob@example.com" }]
    });
  });
});

async function makeScimApp() {
  const services = createServices(["user-event-1", "user-event-2", "user-event-3", "user-event-4", "user-event-5"]);
  const userAccounts = new UserAccountService({
    events: services.events,
    passwords: deterministicPasswords(),
    ids: deterministicIds([
      "user-event-6", "user-event-7", "user-event-8", "user-event-9", "user-event-10",
      "user-event-11", "user-event-12", "user-event-13", "user-event-14", "user-event-15",
      "user-event-16", "user-event-17", "user-event-18", "user-event-19", "user-event-20"
    ]),
    clock: fixedClock(now)
  });
  const roles = new RoleService({
    events: services.events,
    ids: deterministicIds([
      "role-event-1", "role-event-2", "role-event-3", "role-event-4",
      "role-event-5", "role-event-6", "role-event-7", "role-event-8"
    ]),
    clock: fixedClock(now)
  });
  const tenantAdmin = {
    id: "admin@example.com",
    roles: [SYSTEM_MANAGER_ROLE],
    tenantId: "acme"
  };
  await roles.create({ actor: tenantAdmin, role: "User", tenantId: "acme" });
  await roles.create({ actor: tenantAdmin, role: "Task Manager", tenantId: "acme" });
  await roles.create({ actor: tenantAdmin, role: "Engineering", tenantId: "acme" });
  await new RoleCatalogUserRoleValidator({ events: services.events }).validateRoles({ tenantId: "acme", roles: ["User"] });
  const externalIds = new InMemoryScimExternalIdStore();
  const tokensStore = new InMemoryScimTokenStore();
  const atomicStore = new InMemoryScimAtomicStore(services.events, externalIds, tokensStore);
  const scim = new ScimService({
    users: userAccounts,
    roles,
    mappings: new ScimGroupMappingService({
      events: services.events,
      atomicStore,
      ids: deterministicIds(["scim-group-event-1", "scim-group-event-2", "scim-group-event-3", "scim-group-event-4"]),
      clock: fixedClock(now)
    }),
    roleValidator: new RoleCatalogUserRoleValidator({ events: services.events }),
    externalIds,
    atomicStore,
  });
  const tokens = new ScimTokenService({
    tokens: tokensStore,
    tokenSecrets: deterministicPasswords(),
    ids: deterministicIds(["token-1", "secret-1", "audit-event-1", "token-2", "secret-2", "audit-event-2"]),
    events: services.events,
    atomicStore,
    clock: fixedClock(now)
  });
  const adminActor: ActorResolver = unsafeHeaderActorResolver;
  const app = createScimApi({
    scim,
    actor: (request) => tokens.actorFromBearer(request),
    tokenManagement: {
      tokens,
      actor: adminActor
    }
  });
  return { app, services, userAccounts, roles, scim, tokens };
}

async function issueToken(app: Awaited<ReturnType<typeof makeScimApp>>["app"]): Promise<string> {
  const response = await app.request("/api/scim/tokens", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ name: "Okta" })
  });
  const result = (await response.json()) as { data: { token: string } };
  return result.data.token;
}

function deterministicPasswords(): PasswordHasher {
  return {
    async hash(password) {
      return `hash:${password}`;
    },
    async verify(password, encodedHash) {
      return encodedHash === `hash:${password}`;
    }
  };
}
