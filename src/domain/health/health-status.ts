export interface DependencyHealthStatus {
  status: 'ok';
  latencyMs: number;
}

/** TLS of HD's connection to PostgreSQL (`DB_SSL_MODE`, phase 1b.1 of the authentication plan). */
export interface DatabaseSslHealthStatus {
  mode: 'disable' | 'require' | 'verify-full';
  /**
   * Expiry of PostgreSQL's certificate at the most recent TLS handshake (ISO 8601); null before
   * one, or without TLS.
   */
  serverCertificateNotAfter: string | null;
  /**
   * Expiry of the client certificate HD presents on new connections (ISO 8601); null without one.
   */
  clientCertificateNotAfter: string | null;
}

export interface DatabaseHealthStatus extends DependencyHealthStatus {
  ssl: DatabaseSslHealthStatus;
}

/** Whether HD requires client credentials (`AUTH_DISABLED` switches it off outside production). */
export interface AuthenticationHealthStatus {
  mode: 'enforced' | 'disabled';
}

export interface TlsHealthStatus {
  mode: 'required' | 'off';
  clientCertificates: 'off' | 'optional' | 'required';
  /** Expiry of the certificate the listener serves now (ISO 8601); null without TLS. */
  notAfter: string | null;
}

export interface HealthStatus {
  status: 'ok';
  service: string;
  timestamp: string;
  database: DatabaseHealthStatus;
  authentication: AuthenticationHealthStatus;
  tls: TlsHealthStatus;
}
