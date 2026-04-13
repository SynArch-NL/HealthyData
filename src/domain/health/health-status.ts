export interface DependencyHealthStatus {
  status: 'ok';
  latencyMs: number;
}

export interface HealthStatus {
  status: 'ok';
  service: string;
  timestamp: string;
  database: DependencyHealthStatus;
}

