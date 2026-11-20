// @ts-check
import builder from '../../coverage-builder.js';

/**
 * @type {import('monocart-coverage-reports').CoverageReportOptions}
 */
const config = builder({
  bytes: 90,
  statements: 90,
  branches: 80,
  functions: 90,
  lines: 90
});

export default config;
