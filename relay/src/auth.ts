import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { bad, digest, fail, hash, id, iso, keys, record, secret, text, whole } from './contract.ts';
import { transaction } from './db.ts';

export type Grant = 'usage:write:self' | 'usage:read';
export type Scope = Grant | 'pair:admin';
export type Principal = {
  principal_id: string; workspace_id: string; scope: Scope; allowed_source_id: string | null;
  installation_id: string | null; label: string; expires_at_utc: string | null; revoked_at_utc: string | null;
};
const publicColumns = 'principal_id,workspace_id,scope,allowed_source_id,installation_id,label,expires_at_utc,revoked_at_utc';
function grant(input: unknown): Grant {
  if (input !== 'usage:read' && input !== 'usage:write:self') return bad();
  return input;
}
export function authenticate(db: DatabaseSync, authorization: string | undefined, now: number): Principal {
  const token = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
  if (!token) return fail(401, 'invalid_credential');
  const result = db.prepare(`SELECT ${publicColumns} FROM principals WHERE token_hash=?`).get(digest(token)) as Principal | undefined;
  if (!result || result.revoked_at_utc || (result.expires_at_utc && result.expires_at_utc <= iso(now))) return fail(401, 'invalid_credential');
  return result;
}
export function requireScope(principal: Principal, scope: Scope) {
  if (principal.scope !== scope) fail(403, 'insufficient_scope');
}
export function mySource(principal: Principal, proposed: unknown): string {
  requireScope(principal, 'usage:write:self');
  if (typeof proposed !== 'string' || proposed !== principal.allowed_source_id) return fail(403, 'source_not_allowed');
  return proposed;
}
export function createPair(db: DatabaseSync, principal: Principal, input: unknown, now: number) {
  requireScope(principal, 'pair:admin');
  const raw = record(input);
  keys(raw, ['scope', 'source_id', 'label', 'ttl_minutes', 'credential_ttl_days']);
  const scope = grant(raw.scope);
  const source = raw.source_id === undefined ? null : id(raw.source_id);
  if (source && scope === 'usage:read') return bad();
  const ttl = raw.ttl_minutes === undefined ? 15 : whole(raw.ttl_minutes, 60);
  const credentialDays = raw.credential_ttl_days === undefined ? 90 : whole(raw.credential_ttl_days, 365);
  if (!ttl || !credentialDays) return bad();
  const label = raw.label === undefined ? null : text(raw.label, 80);
  return transaction(db, () => {
    if (source) {
      const owner = db.prepare('SELECT workspace_id FROM sources WHERE source_id=?').get(source);
      if (owner && owner.workspace_id !== principal.workspace_id) fail(404, 'source_not_found');
      if (owner && db.prepare(`SELECT 1 FROM principals WHERE allowed_source_id=? AND revoked_at_utc IS NULL
        AND (expires_at_utc IS NULL OR expires_at_utc>?)`).get(source, iso(now))) fail(409, 'source_has_writer');
    }
    const pair_code = secret();
    const expires_at_utc = iso(now + ttl * 60_000);
    db.prepare(`INSERT INTO pairing_codes(code_hash,workspace_id,issuer_id,grant_scope,allowed_source_id,label,expires_at_utc,credential_ttl_days)
      VALUES (?,?,?,?,?,?,?,?)`).run(digest(pair_code), principal.workspace_id, principal.principal_id, scope, source, label, expires_at_utc, credentialDays);
    return { pair_code, expires_at_utc, scope, source_id: source, pairing_fields: ['confirmed_origin', 'pair_code'] };
  });
}
export function redeem(db: DatabaseSync, input: unknown, now: number) {
  const raw = record(input);
  keys(raw, ['pair_code', 'scope', 'device_label', 'installation_id', 'token_hash']);
  const code = text(raw.pair_code, 43);
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return fail(401, 'invalid_pair_code');
  const label = text(raw.device_label, 80);
  const scope = grant(raw.scope);
  const installation_id = id(raw.installation_id);
  const token = raw.token_hash === undefined ? secret() : undefined;
  const tokenHash = token === undefined ? hash(raw.token_hash) : digest(token);
  const at = iso(now);
  return transaction(db, () => {
    const codeHash = digest(code);
    const entry = db.prepare(`SELECT p.* FROM pairing_codes p JOIN principals i ON i.principal_id=p.issuer_id
      WHERE p.code_hash=? AND p.expires_at_utc>? AND p.consumed_at_utc IS NULL AND i.revoked_at_utc IS NULL
      AND (i.expires_at_utc IS NULL OR i.expires_at_utc>?)`).get(codeHash, at, at);
    if (!entry) return fail(401, 'invalid_pair_code');
    if (entry.grant_scope !== scope) return fail(403, 'pair_scope_mismatch');
    if (db.prepare('SELECT 1 FROM principals WHERE installation_id=? OR token_hash=?').get(installation_id, tokenHash))
      return fail(409, 'credential_already_registered');
    const workspace_id = String(entry.workspace_id);
    const allowed_source_id = scope === 'usage:read' ? null : String(entry.allowed_source_id ?? randomUUID());
    const deviceLabel = String(entry.label ?? label);
    if (allowed_source_id) {
      db.prepare('INSERT OR IGNORE INTO sources(source_id,workspace_id,device_label) VALUES (?,?,?)')
        .run(allowed_source_id, workspace_id, deviceLabel);
      const source = db.prepare('SELECT workspace_id FROM sources WHERE source_id=?').get(allowed_source_id);
      if (source?.workspace_id !== workspace_id) return fail(404, 'source_not_found');
      db.prepare('UPDATE principals SET revoked_at_utc=? WHERE allowed_source_id=? AND revoked_at_utc IS NULL AND expires_at_utc<=?')
        .run(at, allowed_source_id, at);
      if (db.prepare('SELECT 1 FROM principals WHERE allowed_source_id=? AND revoked_at_utc IS NULL').get(allowed_source_id))
        return fail(409, 'source_has_writer');
      db.prepare('UPDATE sources SET device_label=? WHERE source_id=?').run(deviceLabel, allowed_source_id);
    }
    const principal_id = randomUUID();
    const expires_at_utc = iso(now + Number(entry.credential_ttl_days) * 86_400_000);
    db.prepare(`INSERT INTO principals(principal_id,workspace_id,token_hash,scope,allowed_source_id,installation_id,label,created_at_utc,expires_at_utc)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(principal_id, workspace_id, tokenHash, scope, allowed_source_id, installation_id, deviceLabel, at, expires_at_utc);
    db.prepare('UPDATE pairing_codes SET consumed_at_utc=? WHERE code_hash=?').run(at, codeHash);
    return { principal_id, workspace_id, scope, allowed_source_id, installation_id, expires_at_utc, ...(token ? { token } : {}) };
  });
}
export function listPrincipals(db: DatabaseSync, principal: Principal) {
  requireScope(principal, 'pair:admin');
  return db.prepare(`SELECT ${publicColumns},created_at_utc FROM principals WHERE workspace_id=? ORDER BY created_at_utc,principal_id`)
    .all(principal.workspace_id);
}
export function revoke(db: DatabaseSync, principal: Principal, requested: unknown, now: number) {
  requireScope(principal, 'pair:admin');
  const principalId = id(requested);
  if (principalId === principal.principal_id) return fail(409, 'cannot_revoke_current_admin');
  const result = db.prepare(`UPDATE principals SET revoked_at_utc=coalesce(revoked_at_utc,?) WHERE workspace_id=? AND principal_id=?`)
    .run(iso(now), principal.workspace_id, principalId);
  if (!result.changes) return fail(404, 'principal_not_found');
  return { principal_id: principalId, revoked: true };
}
