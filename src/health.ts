export interface HealthStatus {
  status: "ok";
  service: "coverme";
}

export function health(): HealthStatus {
  return { status: "ok", service: "coverme" };
}
