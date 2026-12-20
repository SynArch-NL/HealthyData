import { ApiProperty } from '@nestjs/swagger';

import type {
  AuthenticationHealthStatus,
  DatabaseHealthStatus,
  DatabaseSslHealthStatus,
  HealthStatus,
  TlsHealthStatus,
} from '../../domain/health/health-status';

export class DatabaseSslHealthResponseDto implements DatabaseSslHealthStatus {
  @ApiProperty({
    enum: ['disable', 'require', 'verify-full'],
    description: "TLS of HD's connection to PostgreSQL (DB_SSL_MODE).",
  })
  mode!: DatabaseSslHealthStatus['mode'];

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      "Expiry of PostgreSQL's certificate at the most recent TLS handshake; null before one, or without TLS.",
  })
  serverCertificateNotAfter!: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Expiry of the client certificate that HD presents on new connections; null without one.',
  })
  clientCertificateNotAfter!: string | null;
}

export class DatabaseHealthResponseDto implements DatabaseHealthStatus {
  @ApiProperty({
    enum: ['ok'],
    description: "PostgreSQL answered the check over the health check's own connection.",
  })
  status!: 'ok';

  @ApiProperty({ type: 'integer', description: 'How long the check took, in milliseconds.' })
  latencyMs!: number;

  @ApiProperty({ type: DatabaseSslHealthResponseDto })
  ssl!: DatabaseSslHealthResponseDto;
}

export class AuthenticationHealthResponseDto implements AuthenticationHealthStatus {
  @ApiProperty({
    enum: ['enforced', 'disabled'],
    description:
      'Whether HD requires client credentials; disabled only with AUTH_DISABLED=true, outside production.',
  })
  mode!: AuthenticationHealthStatus['mode'];
}

export class TlsHealthResponseDto implements TlsHealthStatus {
  @ApiProperty({ enum: ['required', 'off'], description: 'Whether HD serves HTTPS (TLS_MODE).' })
  mode!: TlsHealthStatus['mode'];

  @ApiProperty({
    enum: ['off', 'optional', 'required'],
    description: 'Whether HD asks for client certificates (TLS_CLIENT_CERT).',
  })
  clientCertificates!: TlsHealthStatus['clientCertificates'];

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Expiry of the certificate that the listener serves now; null without TLS.',
  })
  notAfter!: string | null;
}

/** The answer of `GET /health`, which is public. */
export class HealthResponseDto implements HealthStatus {
  @ApiProperty({ enum: ['ok'], description: 'HD runs and PostgreSQL answers.' })
  status!: 'ok';

  @ApiProperty({ description: 'The name of the service.', example: 'onedb-epd-api' })
  service!: string;

  @ApiProperty({ format: 'date-time', description: 'When HD answered, in ISO 8601 (UTC).' })
  timestamp!: string;

  @ApiProperty({ type: DatabaseHealthResponseDto })
  database!: DatabaseHealthResponseDto;

  @ApiProperty({ type: AuthenticationHealthResponseDto })
  authentication!: AuthenticationHealthResponseDto;

  @ApiProperty({ type: TlsHealthResponseDto })
  tls!: TlsHealthResponseDto;
}
