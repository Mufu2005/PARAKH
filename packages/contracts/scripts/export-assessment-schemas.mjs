// Build contracts first. Run with --check to detect an outdated schema file.
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import * as c from '../dist/assessment-data.js';

const file = new URL(
  '../schemas/assessment-data.v1.schema.json',
  import.meta.url,
);
function portable(schema) {
  const json = z.toJSONSchema(schema, { target: 'draft-7' });
  return JSON.parse(
    JSON.stringify(json, (key, value) =>
      key === '$schema' || key === 'x-bson' ? undefined : value,
    ),
  );
}
const definitions = {};
for (const [name, schema] of Object.entries({
  ...c.schemas,
  FindingEvidence: c.findingEvidence,
  CheckResult: c.checkResult,
  CreateAssessmentRequest: c.createAssessmentRequest,
  AssessmentResponse: c.assessmentResponse,
  RunScope: c.runScope,
  AssessmentScope: c.scope,
  PageQuery: c.pageQuery,
  ...c.inputs,
}))
  definitions[name] = portable(schema);
definitions.AssessmentDetail = {
  type: 'object',
  additionalProperties: false,
  properties: { assessment: { $ref: '#/definitions/AssessmentResponse' } },
  required: ['assessment'],
};
definitions.AssessmentList = {
  type: 'object',
  additionalProperties: false,
  properties: {
    assessments: {
      type: 'array',
      maxItems: 100,
      items: { $ref: '#/definitions/AssessmentResponse' },
    },
    truncated: { type: 'boolean' },
  },
  required: ['assessments', 'truncated'],
};
for (const name of ['assessmentRuns', ...c.recordKinds]) {
  const item = { $ref: '#/definitions/' + name };
  definitions[name + 'Detail'] = {
    type: 'object',
    additionalProperties: false,
    properties: { item },
    required: ['item'],
  };
  definitions[name + 'Page'] = {
    type: 'object',
    additionalProperties: false,
    properties: {
      items: { type: 'array', maxItems: 100, items: item },
      nextCursor: portable(c.objectId.nullable()),
    },
    required: ['items', 'nextCursor'],
  };
}
const catalogue = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'urn:parakh:assessment-data:v1',
  description:
    'Use a named definition for a specific API or internal ingestion boundary.',
  anyOf: Object.keys(c.schemas).map((name) => ({
    $ref: '#/definitions/' + name,
  })),
  definitions,
};
const output = JSON.stringify(catalogue, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if ((await readFile(file, 'utf8')) !== output)
    throw new Error('Rebuild the assessment schema catalogue.');
} else {
  await writeFile(file, output);
}
