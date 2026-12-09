import { readFile } from 'node:fs/promises';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const schema = JSON.parse(await readFile('schema/network-map-v1.schema.json', 'utf8'));
const fixture = JSON.parse(await readFile('fixtures/network-map.example.json', 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validate = ajv.compile(schema);

if (!validate(fixture)) {
  console.error(validate.errors);
  process.exitCode = 1;
} else {
  const unsafe = structuredClone(fixture);
  unsafe.machine_weights.unknown.wallet = 'must be rejected';
  if (validate(unsafe)) {
    console.error('Schema accepted an undocumented nested field');
    process.exitCode = 1;
  } else {
    console.log('Fixture matches the strict schema/network-map-v1.schema.json contract');
  }
}
