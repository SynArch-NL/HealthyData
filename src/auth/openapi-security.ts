import type { OpenAPIObject } from '@nestjs/swagger';

import { REQUIRED_SCOPES_EXTENSION } from './require-scopes.decorator';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const WRITE_SCOPES = new Set(['triples:write', 'triples:transaction']);

export const BEARER_SCHEME_DESCRIPTION =
  "Client credential: `Authorization: Bearer <clientId>.<secret>`. HD holds only the SHA-256 hash of the secret (AUTH_CLIENTS). Where HD asks for client certificates (TLS_CLIENT_CERT), a TLS client certificate of its environment's CA whose CN is the client's certificateSubject authenticates the client instead, and with TLS_CLIENT_CERT=required it is the only credential accepted. A missing, unknown or wrong credential answers 401 with WWW-Authenticate: Bearer; a valid credential without the scope of the operation answers 403 naming the scope.";

/**
 * Completes the OpenAPI document with what the decorators cannot express: each protected
 * operation's description names its scopes (from the `x-required-scopes` extension).
 */
export function documentAuthentication(document: OpenAPIObject): OpenAPIObject {
  for (const pathItem of Object.values(document.paths)) {
    for (const method of METHODS) {
      const operation = pathItem[method];
      if (!operation) continue;

      const scopes = (operation as unknown as Record<string, unknown>)[REQUIRED_SCOPES_EXTENSION] as
        | string[]
        | undefined;
      if (scopes?.length) {
        const sentences = [`Required scope: ${scopes.map((scope) => `\`${scope}\``).join(', ')}.`];
        if (scopes.includes('triples:transaction')) {
          sentences.push(
            'Inserting or deleting SHACL shape triples also requires `shapes:write`, for a dry run too.',
          );
        } else if (scopes.some((scope) => WRITE_SCOPES.has(scope))) {
          sentences.push('Inserting SHACL shape triples also requires `shapes:write`.');
        }
        operation.description = [operation.description, sentences.join(' ')]
          .filter(Boolean)
          .join('\n\n');
      }
    }
  }

  return document;
}
