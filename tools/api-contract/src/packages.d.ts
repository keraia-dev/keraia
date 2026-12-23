// SPDX-License-Identifier: AGPL-3.0-only

// The root type check covers this folder but does not install its tools. These declarations stand in for them.
declare module "ajv/dist/2020.js" {
  export default class Ajv {
    constructor(options?: object);
    addSchema(schema: object): void;
    compile(schema: object): any;
  }
}
declare module "yaml" {
  const YAML: {
    parse(text: string): any;
    parseDocument(text: string): any;
    stringify(value: unknown, options?: object): string;
  };
  export default YAML;
}
