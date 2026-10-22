export interface DependencyHealthStatus {
  status: 'ok';
  latencyMs: number;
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
  database: DependencyHealthStatus;
  authentication: AuthenticationHealthStatus;
  tls: TlsHealthStatus;
}
