import { createAssessmentRequest } from '@parakh/contracts/assessment-data';
import { isIP } from 'node:net';
import { z } from 'zod';

export const nameSchema = z.string().trim().min(2).max(100);
export const projectSchema = z
  .object({
    name: nameSchema,
    description: z.string().trim().max(2000).default(''),
  })
  .strict();
export const organizationSchema = z.object({ name: nameSchema }).strict();
const host = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine(
    (value) =>
      isIP(value) !== 0 ||
      /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(
        value,
      ),
    'Use an exact hostname or IP, without scheme, port or wildcard.',
  );
const path = z
  .string()
  .max(1000)
  .refine(
    (value) =>
      value.startsWith('/') &&
      !/[?#\\%\s]/.test(value) &&
      !value.split('/').some((p) => p === '.' || p === '..'),
    'Use an absolute canonical path without query, fragment or encoded segments.',
  );
const cleanRepository = z
  .string()
  .max(1000)
  .refine((value) => {
    try {
      const u = new URL(value);
      return (
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash
      );
    } catch {
      return false;
    }
  }, 'Repository URL must be HTTPS without credentials, query or fragment.');
export const targetSchema = z
  .object({
    name: nameSchema,
    kind: z.enum([
      'public',
      'staging',
      'localhost',
      'docker',
      'private',
      'repository-only',
    ]),
    environment: z.enum(['development', 'test', 'staging', 'production']),
    accessTypes: z
      .array(
        z.enum([
          'runtime',
          'repository',
          'authenticated-browser',
          'api',
          'database',
        ]),
      )
      .min(1)
      .max(5)
      .refine((a) => new Set(a).size === a.length),
    scope: z
      .array(
        z
          .object({
            scheme: z.enum(['http', 'https']),
            host,
            port: z.number().int().min(1).max(65535),
            pathPrefixes: z.array(path).min(1).max(20),
            excludedPaths: z.array(path).max(20).default([]),
          })
          .strict(),
      )
      .max(20),
    repositories: z
      .array(
        z
          .object({
            url: cleanRepository,
            revision: z
              .string()
              .regex(
                /^[a-fA-F0-9]{40}(?:[a-fA-F0-9]{24})?$/,
                'Use an immutable full commit hash.',
              ),
            paths: z.array(path).min(1).max(20),
          })
          .strict(),
      )
      .max(10),
    credentialRefs: z
      .array(
        z
          .string()
          .regex(
            /^secret:\/\/[a-zA-Z0-9/_-]{1,180}$/,
            'Use an opaque secret:// reference, never a credential.',
          ),
      )
      .max(10)
      .default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    const issue = (message: string) =>
      ctx.addIssue({ code: 'custom', message });
    if (
      v.kind === 'repository-only' &&
      (v.scope.length || v.accessTypes.some((a) => a !== 'repository'))
    )
      issue('Repository-only targets cannot include runtime scope or access.');
    if (
      v.kind !== 'repository-only' &&
      (!v.scope.length || !v.accessTypes.includes('runtime'))
    )
      issue('Runtime targets require scope and runtime access.');
    if (v.accessTypes.includes('repository') !== v.repositories.length > 0)
      issue(
        'Repository access and repository references must be supplied together.',
      );
    if (
      v.kind === 'localhost' &&
      v.scope.some((s) => !['localhost', '127.0.0.1', '::1'].includes(s.host))
    )
      issue('Localhost targets require loopback hosts.');
  });
export const approvalSchema = z
  .object({
    evidenceRef: z.string().regex(/^evidence:\/\/[a-zA-Z0-9/_-]{1,180}$/),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export const assessmentSchema = createAssessmentRequest;
export type TargetInput = z.infer<typeof targetSchema>;
export function allows(
  role: string,
  action: 'read' | 'manage' | 'assess' | 'delete-org',
): boolean {
  if (action === 'delete-org') return role === 'owner';
  if (action === 'manage') return role === 'owner' || role === 'admin';
  if (action === 'assess') return ['owner', 'admin', 'assessor'].includes(role);
  return ['owner', 'admin', 'assessor', 'viewer'].includes(role);
}
