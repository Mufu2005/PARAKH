import { z } from 'zod';
const locator = z.strictObject({ by: z.enum(['role', 'label', 'text', 'testId']), value: z.string().min(1).max(120), role: z.enum(['button', 'link', 'textbox', 'checkbox', 'heading']).optional() }).superRefine((v, ctx) => {
  if ((v.by === 'role') !== Boolean(v.role)) ctx.addIssue({ code: 'custom', message: 'role required only for role locators' });
});
const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('click'), locator }),
  z.strictObject({ type: z.literal('fill'), locator, value: z.string().max(500) }),
  z.strictObject({ type: z.literal('check'), locator }),
]);
const assertion = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('visible'), locator, expected: z.boolean() }),
  z.strictObject({ type: z.literal('text'), locator, expected: z.string().max(500) }),
  z.strictObject({ type: z.literal('url'), expected: z.string().url().max(2048) }),
  z.strictObject({ type: z.literal('status'), expected: z.number().int().min(100).max(599) }),
]);
export const testDefinition = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/),
  actions: z.array(action).max(8).default([]),
  writeRequests: z.array(z.strictObject({ method: z.enum(['POST','PUT','PATCH','DELETE']), path: z.string().regex(/^\/[a-zA-Z0-9/_-]{0,200}$/) })).max(4).default([]),
  assertions: z.array(assertion).min(1).max(12),
});
export type TestDefinition = z.infer<typeof testDefinition>;
export const playwrightRequest = z.strictObject({
  targetId: z.string().min(1), command: z.enum(['ui.discover', 'ui.test']), url: z.string().url().max(2048),
  definition: testDefinition.optional(), writeAuthorization: z.literal(true).optional(),
}).superRefine((v, ctx) => {
  if (v.definition?.writeRequests.length && !v.writeAuthorization) ctx.addIssue({ code: 'custom', message: 'Write authorization required' });
  if ((v.command === 'ui.test') !== Boolean(v.definition)) ctx.addIssue({ code: 'custom', message: 'Test definition required for ui.test only' });
});
export type PlaywrightRequest = z.infer<typeof playwrightRequest>;
