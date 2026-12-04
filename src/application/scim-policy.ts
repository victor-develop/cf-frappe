import { badRequest } from "../core/errors.js";
import type { ScimGroupMappingRecord } from "./scim-group-events.js";
import type { UserAccount } from "../core/user-accounts.js";
import type { JsonValue } from "../core/types.js";

export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const SCIM_PATCH_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:PatchOp";
export const SCIM_ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";
export const SCIM_LIST_RESPONSE_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_SCHEMA_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Schema";
export const SCIM_EXTENSION_PREFIX = "cfFrappe";
export const SCIM_PROVIDER_SUBJECT_PREFIX = "scim:";
export const SCIM_GROUP_ROLES_EXTENSION_SCHEMA =
  "urn:cf-frappe:params:scim:schemas:extension:2.0:GroupRoles";

export interface ScimUserWrite {
  readonly userName?: string | undefined;
  readonly externalId?: string | undefined;
  readonly email?: string | null | undefined;
  readonly roles?: readonly string[] | undefined;
  readonly active?: boolean | undefined;
}

export interface ScimUserPatch extends ScimUserWrite {
  readonly op: "add" | "remove" | "replace";
}

export interface ScimUserResource {
  readonly schemas: readonly string[];
  readonly id: string;
  readonly userName: string;
  readonly externalId?: string | undefined;
  readonly emails?: readonly ScimEmail[];
  readonly roles?: readonly string[];
  readonly active: boolean;
  readonly meta: {
    readonly resourceType: "User";
    readonly created?: string;
    readonly lastModified?: string;
    readonly location?: string;
  };
}

export interface ScimGroupWrite {
  readonly displayName: string;
  readonly description?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly roles?: readonly string[] | undefined;
  readonly members?: readonly string[] | undefined;
}

export interface ScimGroupResource {
  readonly schemas: readonly string[];
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly roles?: readonly string[];
  readonly active: boolean;
  readonly members?: readonly ScimGroupMember[];
  readonly meta: {
    readonly resourceType: "Group";
    readonly created?: string;
    readonly lastModified?: string;
    readonly location?: string;
  };
}

export interface ScimGroupMember {
  readonly value: string;
  readonly display?: string;
}

export interface ScimEmail {
  readonly value: string;
  readonly primary?: boolean;
}

export interface ScimGroupPatch {
  readonly displayName?: string | undefined;
  readonly description?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly roles?: readonly string[] | undefined;
  readonly replaceMembers?: readonly string[] | undefined;
  readonly addMembers: readonly string[];
  readonly removeMembers: readonly string[];
}

export interface ScimListOptions {
  readonly startIndex: number;
  readonly count: number;
}

export interface ScimListResponse<TResource> {
  readonly schemas: readonly string[];
  readonly totalResults: number;
  readonly startIndex: number;
  readonly itemsPerPage: number;
  readonly Resources: readonly unknown[];
}

export const SCIM_DEFAULT_PAGE_SIZE = 100;
export const SCIM_MAX_PAGE_SIZE = 1_000;

export function parseScimUser(value: unknown): ScimUserWrite {
  const body = scimObject(value, "SCIM user");
  const userName = scimOptionalString(body, ["userName", "username"], "userName");
  const externalId = scimOptionalString(body, ["externalId", "externalid"], "externalId");
  const email = parseScimEmail(scimBodyValue(body, "emails")) ?? scimOptionalString(body, ["email"], "email");
  const roles = parseScimRoleValues(scimBodyValue(body, "roles"));
  const groups = parseScimGroupValues(scimBodyValue(body, "groups"));
  const activeValue = scimBodyValue(body, "active");
  const active = activeValue === undefined ? undefined : parseScimBoolean(activeValue, "active");
  return {
    ...(userName === undefined ? {} : { userName }),
    ...(externalId === undefined ? {} : { externalId }),
    ...(email === undefined ? {} : { email }),
    ...(roles === undefined ? {} : { roles }),
    ...(groups === undefined ? {} : { roles: groups }),
    ...(active === undefined ? {} : { active })
  };
}

export function parseScimPatch(value: unknown): readonly ScimUserPatch[] {
  const body = scimObject(value, "SCIM patch operation");
  const operations = scimBodyValue(body, "Operations");
  if (!Array.isArray(operations) || operations.length === 0) {
    throw badRequest("SCIM patch Operations must include at least one operation");
  }
  return operations.map((operation) => parseScimPatchOperation(operation));
}

export function applyScimUserPatch(
  current: ScimUserResource,
  patches: readonly ScimUserPatch[]
): ScimUserWrite {
  const result: MutableScimUserWrite = {
    userName: current.userName,
    externalId: current.externalId,
    ...(current.emails === undefined || current.emails.length === 0 ? {} : { email: current.emails[0]?.value }),
    roles: [...(current.roles ?? [])],
    active: current.active
  };
  for (const patch of patches) {
    if (patch.userName !== undefined) {
      result.userName = patch.userName;
    }
    if ("externalId" in patch) {
      result.externalId = patch.externalId;
    }
    if ("email" in patch) {
      result.email = patch.email;
    }
    if (patch.roles !== undefined) {
      result.roles = scimPatchCollection(result.roles ?? [], patch.roles, patch.op);
    }
    if (patch.active !== undefined) {
      result.active = patch.active;
    }
  }
  return result;
}

export function parseScimGroup(value: unknown): ScimGroupWrite {
  const body = scimObject(value, "SCIM group");
  const displayName = scimOptionalString(body, ["displayName", "displayname"], "displayName");
  if (displayName === undefined) {
    throw badRequest("SCIM group displayName is required");
  }
  const description = scimOptionalString(body, ["description"], "description");
  const activeValue = scimBodyValue(body, "active");
  const enabled = activeValue === undefined ? undefined : parseScimBoolean(activeValue, "active");
  const roles = parseScimRoleValues(
    scimBodyValue(body, `${SCIM_EXTENSION_PREFIX}Roles`) ?? scimBodyValue(body, "roles")
  );
  const members = parseScimMemberIds(scimBodyValue(body, "members"), false);
  return {
    displayName,
    ...(description === undefined ? {} : { description }),
    ...(enabled === undefined ? {} : { enabled }),
    ...(roles === undefined ? {} : { roles }),
    ...(members.length === 0 ? {} : { members })
  };
}

export function parseScimGroupPatch(current: ScimGroupResource, value: unknown): ScimGroupPatch {
  const body = scimObject(value, "SCIM patch operation");
  const operations = scimBodyValue(body, "Operations");
  if (!Array.isArray(operations) || operations.length === 0) {
    throw badRequest("SCIM patch Operations must include at least one operation");
  }
  const result: MutableScimGroupPatch = {
    addMembers: [],
    removeMembers: []
  };
  for (const operation of operations) {
    const patch = scimObject(operation, "SCIM patch operation");
    const op = scimOptionalString(patch, ["op"], "op")?.toLowerCase();
    const path = scimOptionalString(patch, ["path"], "path");
    const value = patch.value;
    if (op !== "add" && op !== "remove" && op !== "replace") {
      throw badRequest("SCIM patch op must be add, remove, or replace");
    }
    const field = path === undefined ? undefined : scimPathField(path);
    if (field === "description") {
      if (op !== "replace") {
        throw badRequest("SCIM group description supports replace operations only");
      }
      result.description = scimOptionalString(patch, ["value"], "description");
      continue;
    }
    if (field === "active" || field === "enabled") {
      result.enabled = parseScimBoolean(value, "active");
      continue;
    }
    if (field === `${SCIM_EXTENSION_PREFIX.toLowerCase()}roles` || field === "roles") {
      const roles = parseScimRoleValues(value);
      if (roles === undefined) {
        throw badRequest("SCIM group role patch requires role values");
      }
      if (op === "replace") {
        result.roles = roles;
      } else if (op === "add") {
        result.roles = [...new Set([...(result.roles ?? []), ...roles])];
      } else {
        const removing = new Set(roles.map((role) => role.toLowerCase()));
        result.roles = (result.roles ?? []).filter((role) => !removing.has(role.toLowerCase()));
      }
      continue;
    }
    if (field === undefined) {
      if (op !== "replace") {
        throw badRequest("SCIM group replace without a path is the only supported no-path operation");
      }
      const replacement = parseScimGroup(patch.value);
      result.displayName = replacement.displayName;
      result.description = replacement.description;
      result.enabled = replacement.enabled;
      result.roles = replacement.roles;
      if (replacement.members !== undefined) {
        result.replaceMembers = replacement.members;
      }
      continue;
    }
    if (field !== "members") {
      throw badRequest(`SCIM group patch path '${path}' is not supported`);
    }
    const filterValue = scimMemberFilterValue(path ?? "");
    const memberIds = filterValue === undefined
      ? parseScimMemberIds(value, op === "remove")
      : [filterValue];
    if (op === "add") {
      result.addMembers.push(...memberIds);
      continue;
    }
    if (op === "remove") {
      if (memberIds.length === 0 && path !== undefined && scimPathField(path) === "members") {
        result.removeMembers.push(...(current.members ?? []).map((member) => member.value));
        continue;
      }
      result.removeMembers.push(...memberIds);
      continue;
    }
    result.replaceMembers = memberIds;
  }
  return result;
}

export function parseScimListOptions(query: URLSearchParams): ScimListOptions {
  const startIndex = parseScimQueryInteger(query.get("startIndex"), "startIndex", 1, Number.MAX_SAFE_INTEGER, 1);
  const count = parseScimQueryInteger(query.get("count"), "count", 1, SCIM_MAX_PAGE_SIZE, SCIM_DEFAULT_PAGE_SIZE);
  return { startIndex, count };
}

export function scimListResponse<TResource>(
  resources: readonly TResource[],
  startIndex: number,
  totalResults: number
): ScimListResponse<TResource> {
  return {
    schemas: [SCIM_LIST_RESPONSE_SCHEMA],
    totalResults,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources as readonly unknown[]
  };
}

export function scimUserResource(
  account: UserAccount,
  externalId: string | undefined,
  location: string
): ScimUserResource {
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: account.userId,
    userName: account.userId,
    ...(externalId === undefined ? {} : { externalId }),
    ...(account.email === undefined ? {} : { emails: [{ value: account.email, primary: true }] }),
    roles: [...account.roles],
    active: account.enabled,
    meta: {
      resourceType: "User",
      ...(account.createdAt === undefined ? {} : { created: account.createdAt }),
      ...(account.updatedAt === undefined ? {} : { lastModified: account.updatedAt }),
      location
    }
  };
}

export function scimGroupResource(
  group: ScimGroupMappingRecord,
  location: string,
  members: readonly ScimGroupMember[] = []
): ScimGroupResource {
  return {
    schemas: [SCIM_GROUP_SCHEMA, SCIM_GROUP_ROLES_EXTENSION_SCHEMA],
    id: group.groupId,
    displayName: group.displayName,
    ...(group.description === undefined ? {} : { description: group.description }),
    ...(group.roles.length === 0 ? {} : { roles: [...group.roles] }),
    active: group.enabled,
    members,
    meta: {
      resourceType: "Group",
      ...(group.createdAt === undefined ? {} : { created: group.createdAt }),
      ...(group.updatedAt === undefined ? {} : { lastModified: group.updatedAt }),
      location
    }
  };
}

export function scimUserFilterMatches(resource: ScimUserResource, filter: string | undefined): boolean {
  if (filter === undefined) {
    return true;
  }
  const parsed = parseScimEqualityFilter(filter);
  if (parsed === undefined) {
    throw badRequest("SCIM filter must use the form 'attribute eq \"value\"'");
  }
  const actual = scimUserFilterValue(resource, parsed.attribute);
  if (!isSupportedScimUserFilterAttribute(parsed.attribute)) {
    throw badRequest(`SCIM filter attribute '${parsed.attribute}' is not supported`);
  }
  if (actual === undefined) {
    return false;
  }
  return actual.localeCompare(parsed.value, undefined, { sensitivity: "accent" }) === 0;
}

function isSupportedScimUserFilterAttribute(attribute: string): boolean {
  return ["id", "username", "externalid", "email", "emails.value"].includes(
    scimAttributePath(attribute)
  );
}

export function scimGroupFilterMatches(resource: ScimGroupResource, filter: string | undefined): boolean {
  if (filter === undefined) {
    return true;
  }
  const parsed = parseScimEqualityFilter(filter);
  if (parsed === undefined) {
    throw badRequest("SCIM filter must use the form 'attribute eq \"value\"'");
  }
  const attribute = scimAttributePath(parsed.attribute);
  const actual = attribute === "id" ? resource.id : attribute === "displayname" ? resource.displayName : undefined;
  if (actual === undefined) {
    throw badRequest(`SCIM filter attribute '${parsed.attribute}' is not supported`);
  }
  return actual.localeCompare(parsed.value, undefined, { sensitivity: "accent" }) === 0;
}

export function scimExternalId(account: UserAccount, requested?: string | undefined): string | undefined {
  if (requested !== undefined) {
    return requested;
  }
  const provider = account.providers?.find((link) => link.provider === "scim");
  if (provider === undefined || provider.subject === `scim:${account.userId}`) {
    return undefined;
  }
  return provider.subject;
}

interface MutableScimUserWrite {
  userName: string;
  externalId: string | undefined;
  email?: string | null | undefined;
  roles: readonly string[];
  active: boolean | undefined;
}

interface MutableScimGroupPatch {
  displayName?: string | undefined;
  description?: string | undefined;
  enabled?: boolean | undefined;
  roles?: readonly string[] | undefined;
  replaceMembers?: readonly string[] | undefined;
  addMembers: string[];
  removeMembers: string[];
}

function parseScimPatchOperation(operation: unknown): ScimUserPatch {
  const operationBody = scimObject(operation, "SCIM patch operation");
  const op = scimOptionalString(operationBody, ["op"], "op")?.toLowerCase();
  if (op !== "add" && op !== "remove" && op !== "replace") {
    throw badRequest("SCIM patch op must be add, remove, or replace");
  }
  const path = scimOptionalString(operationBody, ["path"], "path");
  if (path === undefined) {
    if (op === "remove") {
      throw badRequest("SCIM user remove requires a path");
    }
    return { op, ...parseScimUserPatchValue(operationBody.value) };
  }
  const field = scimPathField(path);
  const value = operationBody.value;
  if (field === "username") {
    const userName = scimOptionalString(operationBody, ["value"], "userName");
    return { op, ...(userName === undefined ? {} : { userName }) };
  }
  if (field === "externalid") {
    const externalId = scimOptionalString(operationBody, ["value"], "externalId");
    return op === "remove" ? { op, externalId: undefined } : { op, externalId };
  }
  if (field === "emails" || field === "email") {
    const email = parseScimEmail(value);
    return op === "remove" ? { op, email: null } : { op, email };
  }
  if (field === "active") {
    return { op, active: parseScimBoolean(value, "active") };
  }
  if (field === "roles") {
    return { op, roles: parseScimRoleValues(value) ?? [] };
  }
  if (field === "groups" || field === "members") {
    const filterValue = scimMemberFilterValue(path);
    const groups = filterValue === undefined ? parseScimGroupValues(value) : [filterValue];
    if (groups === undefined && op !== "remove") {
      throw badRequest("SCIM group patch requires group values");
    }
    return { op, roles: groups ?? [] };
  }
  throw badRequest(`SCIM user patch path '${path}' is not supported`);
}

function parseScimUserPatchValue(value: unknown): ScimUserWrite {
  const body = scimObject(value, "SCIM patch value");
  return parseScimUser(body);
}

function parseScimEmail(value: unknown): string | undefined {
  if (typeof value === "string") {
    return scimText(value, "email");
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  for (const entry of value) {
    const item = typeof entry === "object" && entry !== null && !Array.isArray(entry)
      ? entry as Record<string, unknown>
      : undefined;
    const email = item === undefined ? undefined : scimText(item.value, "email");
    if (email !== undefined) {
      return email;
    }
  }
  return undefined;
}

function parseScimRoleValues(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const roles: string[] = [];
  for (const entry of value) {
    const role = scimText(
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? (entry as Record<string, unknown>).value
        : entry,
      "role"
    );
    if (role !== undefined) {
      roles.push(role);
    }
  }
  return roles;
}

function parseScimGroupValues(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const groups: string[] = [];
  for (const entry of value) {
    const item = typeof entry === "object" && entry !== null && !Array.isArray(entry)
      ? entry as Record<string, unknown>
      : undefined;
    const group = item === undefined
      ? scimText(entry, "group")
      : scimText(item.value ?? item.displayName, "group");
    if (group !== undefined) {
      groups.push(group);
    }
  }
  return groups;
}

function parseScimMemberIds(value: unknown, allowEmpty: boolean): readonly string[] {
  const values = Array.isArray(value) ? value : value === undefined && allowEmpty ? [] : [value];
  const memberIds: string[] = [];
  for (const entry of values) {
    const item = typeof entry === "object" && entry !== null && !Array.isArray(entry)
      ? entry as Record<string, unknown>
      : undefined;
    const memberId = item === undefined ? scimText(entry, "member") : scimText(item.value, "member");
    if (memberId !== undefined) {
      memberIds.push(memberId);
    }
  }
  return memberIds;
}

function scimPatchCollection(
  current: readonly string[],
  values: readonly string[],
  op: "add" | "remove" | "replace"
): readonly string[] {
  if (op === "replace") {
    return [...new Set(values)];
  }
  const currentSet = new Set(current.map((item) => item.toLowerCase()));
  if (op === "add") {
    return [...current, ...values.filter((value) => !currentSet.has(value.toLowerCase()))];
  }
  if (values.length === 0) {
    return [];
  }
  const removing = new Set(values.map((item) => item.toLowerCase()));
  return current.filter((item) => !removing.has(item.toLowerCase()));
}

function scimMemberFilterValue(path: string): string | undefined {
  const match = /value eq "((?:\\.|[^"])*)"/u.exec(path);
  const value = match?.[1];
  return value === undefined ? undefined : unquoteScimValue(value);
}

function scimPathField(path: string): string {
  const attribute = scimAttributePath(path.split(".")[0] ?? path);
  return attribute.split("[")[0] ?? attribute;
}

function scimAttributePath(path: string): string {
  const lastSchemaSegment = path.split(":").pop() ?? path;
  return lastSchemaSegment.trim().toLowerCase();
}

function parseScimEqualityFilter(filter: string): { readonly attribute: string; readonly value: string } | undefined {
  const match = /^([\w.]+)\s+eq\s+"((?:\\.|[^"])*)"$/u.exec(filter.trim());
  if (match === null) {
    return undefined;
  }
  return {
    attribute: match[1]?.toLowerCase() ?? "",
    value: unquoteScimValue(match[2] ?? "")
  };
}

function scimUserFilterValue(resource: ScimUserResource, attribute: string): string | undefined {
  const normalized = scimAttributePath(attribute);
  switch (normalized) {
    case "id":
    case "username":
      return resource.userName;
    case "externalid":
      return resource.externalId;
    case "email":
    case "emails.value":
      return resource.emails?.[0]?.value;
    default:
      return undefined;
  }
}

function unquoteScimValue(value: string): string {
  try {
    return JSON.parse(`"${value.replaceAll('"', '\\"')}"`) as string;
  } catch {
    return value;
  }
}

function scimObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw badRequest(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function scimBodyValue(body: Record<string, unknown>, name: string): unknown {
  const normalized = name.toLowerCase();
  const exact = body[name];
  if (exact !== undefined) {
    return exact;
  }
  const key = Object.keys(body).find((candidate) => candidate.toLowerCase() === normalized);
  return key === undefined ? undefined : body[key];
}

function scimOptionalString(
  body: Record<string, unknown>,
  names: readonly string[],
  field: string
): string | undefined {
  for (const name of names) {
    const value = scimBodyValue(body, name);
    if (value !== undefined) {
      return scimText(value, field);
    }
  }
  return undefined;
}

function scimText(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw badRequest(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function parseScimBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw badRequest(`${field} must be a boolean`);
  }
  return value;
}

function parseScimQueryInteger(
  value: string | null,
  label: string,
  minimum: number,
  maximum: number,
  fallback: number
): number {
  if (value === null) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw badRequest(`${label} must be an integer between ${minimum} and ${maximum}`);
  }
  return parsed;
}
